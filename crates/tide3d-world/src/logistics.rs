//! A shared depot and a single carrier. The world owns the orders, clocks,
//! stock and money independently of any visible site or region.
use crate::{
    supply::{Recipe, Transfer, advance_closure},
    workforce::ProductionCrew,
};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Site {
    pub id: String,
    pub stock: u64,
    pub input: u64,
    pub output: u64,
    pub period: u64,
    pub price: u64,
    pub batch: u64,
    pub rank: u32,
}

impl Site {
    fn recipe(&self) -> Recipe {
        Recipe {
            input: self.input,
            output: self.output,
            period: self.period,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Plan {
    pub capacity: u64,
    pub burst: u8,
    pub sites: Vec<Site>,
    pub travel: u64,
    pub freight: u64,
    pub credits: u64,
}

impl std::str::FromStr for Plan {
    type Err = String;
    fn from_str(text: &str) -> Result<Self, Self::Err> {
        serde_json::from_str(text).map_err(|err| format!("Invalid logistics plan: {err}"))
    }
}

impl Plan {
    fn validate(&self) -> Result<(), String> {
        let mut ids = HashSet::new();
        let max = 1_000_000;
        if !(1..=64).contains(&self.sites.len())
            || !(1..=max).contains(&self.travel)
            || self.capacity > 2 * max
            || self.freight > max
            || self.credits > max
            || self.sites.iter().any(|f| {
                f.id.trim().is_empty()
                    || f.id.trim() != f.id
                    || f.id.len() > 256
                    || !ids.insert(&f.id)
                    || [f.batch, f.input, f.output, f.period]
                        .iter()
                        .any(|n| !(1..=max).contains(n))
                    || f.stock > max
                    || f.batch > self.capacity
                    || u64::from(f.rank) > max
                    || f.price > max
                    || f.output * f.price > max
            })
        {
            return Err("Invalid logistics plan or duplicate site".into());
        }
        Ok(())
    }
    // Assign worker remainders and break queue ties by policy, independent
    // of the order a loader happened to enumerate sites.
    fn order(&self) -> Vec<usize> {
        let mut order = (0..self.sites.len()).collect::<Vec<_>>();
        order.sort_unstable_by_key(|&i| (self.sites[i].rank, &self.sites[i].id));
        order
    }
}

#[derive(Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Production {
    pub stock: u64,
    pub produced: u64,
    pub consumed: u64,
    pub delivered: u64,
    pub orders: u64,
    pub starved_ticks: u64,
    pub makers: u32,
    pub requested: Option<u64>,
    due: u64,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Ledger {
    pub plan: Plan,
    pub sites: Vec<Production>,
    pub shipment: Option<Transfer<usize>>,
    pub priority: Option<usize>,
    pub remaining: u32,
    pub tick: u64,
    pub credits: u64,
    pub spent: u64,
    pub reserve: u64,
    pub extracted: u64,
    express: u8,
}

impl Ledger {
    fn consistent(&self, workforce: &ProductionCrew) -> bool {
        let cap = self.plan.capacity;
        let limit = 1_u64 << 53;
        let count = self.sites.len();
        if self.tick != workforce.tick()
            || count != self.plan.sites.len()
            || self.express > self.plan.burst
            || self.priority.is_some_and(|i| i >= count)
            || self.reserve > cap
            || self.extracted >= limit
            || self.credits >= limit
            || self.spent >= limit
            || self.shipment.as_ref().is_some_and(|s| {
                s.terms >= count
                    || s.departed == 0
                    || !s.in_flight(self.tick)
                    || s.quantity != self.plan.sites[s.terms].batch
                    || s.duration != self.plan.travel
            })
        {
            return false;
        }
        let mut income = 0u128;
        let mut loads = 0u128;
        let mut orders = 0u128;
        let mut assigned = 0u64;
        for (i, (p, r)) in self.sites.iter().zip(&self.plan.sites).enumerate() {
            let in_transit = self.shipment.as_ref().is_some_and(|s| s.terms == i);
            let eligible = !in_transit && p.stock <= r.recipe().reorder_at(self.plan.travel);
            if [
                p.stock,
                p.produced,
                p.consumed,
                p.delivered,
                p.orders,
                p.starved_ticks,
                p.due,
            ]
            .iter()
            .any(|n| *n >= limit)
                || p.starved_ticks > self.tick
                || p.orders < u64::from(in_transit)
                || p.stock + p.consumed != r.stock + p.delivered
                || (p.orders - u64::from(in_transit)).checked_mul(r.batch) != Some(p.delivered)
                || !p.consumed.is_multiple_of(r.input)
                || (p.consumed / r.input).checked_mul(r.output) != Some(p.produced)
                || p.due < r.period
                || p.due > self.tick + r.period
                || (p.consumed / r.input)
                    .checked_mul(r.period)
                    .is_none_or(|n| n > p.due - r.period)
                || (p.consumed == 0 && p.due != r.period)
                || p.requested.is_some() != eligible
                || p.requested.is_some_and(|t| t > self.tick)
            {
                return false;
            }
            assigned += u64::from(p.makers);
            income += u128::from(p.produced) * u128::from(r.price);
            orders += u128::from(p.orders);
            loads += u128::from(p.orders) * u128::from(r.batch);
        }
        assigned == u64::from(workforce.staffing()[2])
            && orders <= u128::from(self.tick.div_ceil(self.plan.travel))
            && u128::from(cap + self.extracted - self.reserve) == loads
            && u128::from(self.spent) == orders * u128::from(self.plan.freight)
            && income + u128::from(self.plan.credits) == u128::from(self.credits + self.spent)
    }

    fn request(&mut self) {
        for (i, (p, r)) in self.sites.iter_mut().zip(&self.plan.sites).enumerate() {
            if p.stock <= r.recipe().reorder_at(self.plan.travel)
                && !self.shipment.as_ref().is_some_and(|s| s.terms == i)
            {
                p.requested.get_or_insert(self.tick);
            }
        }
    }

    fn depart(&mut self, order: &[usize]) {
        if self.remaining != 0 || self.shipment.is_some() || self.credits < self.plan.freight {
            return;
        }
        let mut queue = order
            .iter()
            .copied()
            .filter(|&i| self.sites[i].requested.is_some());
        let Some(oldest) = queue.clone().min_by_key(|&i| self.sites[i].requested) else {
            return;
        };
        let preferred = self.priority.filter(|&i| self.sites[i].requested.is_some());
        let competing = preferred.is_some() && queue.nth(1).is_some();
        let fast = competing && self.express < self.plan.burst;
        let target = if fast { preferred.unwrap() } else { oldest };
        let quantity = self.plan.sites[target].batch;
        if Transfer::dispatch(
            &mut self.shipment,
            &mut self.reserve,
            quantity,
            self.tick,
            self.plan.travel,
            target,
        )
        .is_err()
        {
            return;
        }
        self.express = if fast { self.express + 1 } else { 0 };
        self.credits -= self.plan.freight;
        self.spent += self.plan.freight;
        self.sites[target].requested = None;
        self.sites[target].orders += 1;
    }
}

pub struct Logistics {
    state: Ledger,
    workers: ProductionCrew,
    order: Vec<usize>,
}

impl Logistics {
    pub fn new(count: u32, seed: u32, plan: Plan) -> Result<Self, String> {
        plan.validate()?;
        let mut state = Ledger {
            credits: plan.credits,
            reserve: plan.capacity,
            sites: plan
                .sites
                .iter()
                .map(|r| Production {
                    stock: r.stock,
                    due: r.period,
                    ..Default::default()
                })
                .collect(),
            plan,
            tick: 0,
            remaining: 0,
            priority: None,
            shipment: None,
            spent: 0,
            extracted: 0,
            express: 0,
        };
        state.request();
        Ok(Self {
            order: state.plan.order(),
            state,
            workers: ProductionCrew::new(count, seed, "")?,
        })
    }
    pub fn restore(count: u32, seed: u32, plan: Plan, saved: &str) -> Result<Self, String> {
        if saved.is_empty() {
            return Self::new(count, seed, plan);
        }
        plan.validate()?;
        let (version, state, team): (u8, Ledger, String) =
            serde_json::from_str(saved).map_err(|_| "Invalid logistics checkpoint")?;
        if version != 2 || state.plan != plan || team.is_empty() {
            return Err("Logistics plan mismatch".into());
        }
        let workers = ProductionCrew::new(count, seed, &team)?;
        if !state.consistent(&workers) {
            return Err("Inconsistent logistics checkpoint".into());
        }
        Ok(Self {
            state,
            workers,
            order: plan.order(),
        })
    }
    pub fn snapshot(&self) -> String {
        serde_json::to_string(&(2u8, &self.state, self.workers.snapshot()))
            .expect("integer logistics state")
    }
    pub fn ledger(&self) -> &Ledger {
        &self.state
    }
    pub fn workers(&self) -> &ProductionCrew {
        &self.workers
    }
    pub fn prioritize(&mut self, id: Option<&str>) -> Result<(), String> {
        self.state.priority = id
            .map(|id| {
                self.state
                    .plan
                    .sites
                    .iter()
                    .position(|f| f.id == id)
                    .ok_or("Unknown site")
            })
            .transpose()?;
        Ok(())
    }

    pub fn prioritize_index(&mut self, index: Option<usize>) -> Result<(), String> {
        if index.is_some_and(|i| i >= self.state.sites.len()) {
            return Err("Unknown site".into());
        }
        self.state.priority = index;
        Ok(())
    }

    /// A closure suspends new departures only. The destination and load
    /// selected at departure remain immutable through delivery and recovery.
    pub fn step(&mut self, closure: Option<u32>) {
        let s = &mut self.state;
        s.tick += 1;
        advance_closure(&mut s.remaining, closure);
        if let Some(order) = Transfer::receive(&mut s.shipment, s.tick) {
            let site = &mut s.sites[order.terms];
            site.stock += order.quantity;
            site.delivered += order.quantity;
        }
        s.request();
        let cap = s.plan.capacity;
        let demanded = s
            .sites
            .iter()
            .zip(&s.plan.sites)
            .filter(|(p, r)| p.stock >= r.input)
            .count();
        self.workers.step([
            s.reserve < cap,
            s.shipment.is_some()
                || (s.remaining == 0
                    && s.credits >= s.plan.freight
                    && s.sites.iter().any(|p| p.requested.is_some())),
            demanded != 0,
        ]);
        let [gatherers, carriers, makers] = self.workers.staffing();
        let supply = (cap - s.reserve).min(u64::from(gatherers));
        s.reserve += supply;
        s.extracted += supply;
        // Split makers over sites that have inputs. Rotate any remainder
        // so a small crew can operate more than one site.
        let mut slot = 0;
        for &i in &self.order {
            let (p, r) = (&mut s.sites[i], &s.plan.sites[i]);
            p.makers = 0;
            if p.stock >= r.input {
                let n = demanded as u32;
                p.makers = makers / n
                    + u32::from((slot + (s.tick % u64::from(n)) as u32) % n < makers % n);
                slot += 1;
                if p.makers > 0
                    && let Some(units) = r.recipe().produce(&mut p.stock, &mut p.due, s.tick)
                {
                    p.consumed += r.input;
                    p.produced += units;
                    s.credits += units * r.price;
                }
            }
            p.starved_ticks += u64::from(p.stock < r.input);
        }
        s.request();
        if carriers > 0 {
            s.depart(&self.order);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sites() -> Plan {
        Plan {
            credits: 60,
            freight: 2,
            travel: 210,
            burst: 2,
            capacity: 12,
            sites: [("yard", 1, 16), ("mill", 2, 5)]
                .into_iter()
                .map(|(id, output, price)| Site {
                    id: id.into(),
                    stock: 0,
                    input: 2,
                    output,
                    price,
                    batch: 6,
                    rank: u32::from(id == "mill"),
                    period: 60,
                })
                .collect(),
        }
    }

    fn run(priority: Option<&str>) -> Logistics {
        let mut sim = Logistics::new(100, 7104, sites()).unwrap();
        sim.prioritize(priority).unwrap();
        let mut dispatches = vec![];
        for tick in 1..=1260 {
            sim.step((tick == 1).then_some(240));
            let s = sim.ledger();
            assert!(s.consistent(sim.workers()));
            assert_eq!(s.tick, tick);
            if tick <= 240 {
                assert_eq!(s.credits, 60);
                assert_eq!(sim.workers().staffing(), [0, 0, 0]);
                assert!(s.sites.iter().all(|p| p.requested == Some(0)));
            }
            if let Some(load) = &s.shipment
                && load.departed == tick
            {
                dispatches.push(load.terms);
            }
            if tick == 451 {
                assert!(sim.workers().staffing()[2] > 0);
                assert_eq!(s.sites.iter().map(|p| p.delivered).sum::<u64>(), 6);
            }
        }
        assert_eq!(
            dispatches,
            match priority {
                Some("yard") => vec![0, 0, 1, 0, 0],
                Some("mill") => vec![1, 1, 0, 1, 1],
                _ => vec![0, 1, 0, 1, 0],
            }
        );
        sim
    }

    #[test]
    fn order_is_independent_of_declaration_and_priority_budget_is_policy() {
        let mut plan = sites();
        plan.burst = 1;
        plan.sites.reverse();
        let mut a = Logistics::new(100, 7104, plan.clone()).unwrap();
        plan.sites.reverse();
        let mut b = Logistics::new(100, 7104, plan).unwrap();
        for sim in [&mut a, &mut b] {
            sim.prioritize(Some("yard")).unwrap();
        }
        for tick in 1..=720 {
            a.step(None);
            b.step(None);
            let left = a.ledger();
            let right = b.ledger();
            assert_eq!(left.credits, right.credits);
            for (x, y) in left.sites.iter().zip(right.sites.iter().rev()) {
                assert_eq!(
                    (x.produced, x.makers, x.orders),
                    (y.produced, y.makers, y.orders)
                );
            }
            if tick == 211 {
                assert_eq!(right.shipment.unwrap().terms, 1);
            }
        }
    }

    #[test]
    fn shared_capacity_changes_output_and_revenue_without_starving_peers() {
        let a = run(Some("yard"));
        let b = run(Some("mill"));
        let balanced = run(None);
        for (sim, yard, mill) in [(&a, 9, 6), (&b, 3, 18), (&balanced, 6, 12)] {
            let s = sim.ledger();
            assert_eq!([s.sites[0].produced, s.sites[1].produced], [yard, mill]);
            assert_eq!(s.spent, 10);
            assert_eq!(s.credits, 60 + yard * 16 + mill * 5 - 10);
        }
    }

    #[test]
    fn in_flight_commitment_survives_closure_reprioritization_and_save() {
        for count in [1, 6, 100, 1000, 10000] {
            let mut a = Logistics::new(count, 7104, sites()).unwrap();
            a.prioritize(Some("yard")).unwrap();
            for _ in 0..100 {
                a.step(None);
            }
            assert_eq!(a.ledger().shipment.as_ref().unwrap().terms, 0);
            a.prioritize(Some("mill")).unwrap();
            a.step(Some(120));
            let mut b = Logistics::restore(count, 7104, sites(), &a.snapshot()).unwrap();
            for tick in 102..=550 {
                a.step(None);
                b.step(None);
                assert!(a.ledger().consistent(a.workers()));
                if tick == 211 {
                    assert!(b.ledger().shipment.is_none());
                    assert_eq!(b.ledger().sites[0].delivered, 6);
                    assert_eq!(b.ledger().spent, 2);
                }
            }
            assert_eq!(a.snapshot(), b.snapshot());
            assert!(b.ledger().sites[1].orders > 0);
        }
    }

    #[test]
    fn validate_depot_cash_queue_and_carrier_before_restore() {
        let mut sim = Logistics::new(12, 42, sites()).unwrap();
        sim.step(None);
        let saved = sim.snapshot();
        let valid: serde_json::Value = serde_json::from_str(&saved).unwrap();
        for field in ["credits", "reserve", "spent", "tick", "express", "priority"] {
            let mut invalid = valid.clone();
            invalid[1][field] = serde_json::json!(123456);
            assert!(
                Logistics::restore(12, 42, sites(), &invalid.to_string()).is_err(),
                "{field}"
            );
        }
        for field in ["departed", "terms", "quantity", "duration"] {
            let mut invalid = valid.clone();
            invalid[1]["shipment"][field] = serde_json::json!(1_000);
            assert!(Logistics::restore(12, 42, sites(), &invalid.to_string()).is_err());
        }
        let mut bad = sites();
        bad.sites[1].id = "yard".into();
        assert!(Logistics::new(12, 42, bad).is_err());
        let mut poor = sites();
        poor.credits = 1;
        let mut sim = Logistics::new(12, 42, poor).unwrap();
        sim.step(None);
        assert!(sim.ledger().shipment.is_none());
        assert_eq!(sim.ledger().spent, 0);
    }
}
