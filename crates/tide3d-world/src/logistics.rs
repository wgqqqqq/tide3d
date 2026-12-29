//! A shared depot and a single carrier. The world owns the orders, clocks,
//! stock and money independently of any visible factory or region.
use crate::workforce::Workforce;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Factory {
    pub id: String,
    pub stock: u64,
    pub input: u64,
    pub output: u64,
    pub period: u64,
    pub price: u64,
    pub batch: u64,
}

impl Factory {
    fn threshold(&self, travel: u64) -> u64 {
        self.input * travel.div_ceil(self.period)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Plan {
    pub factories: Vec<Factory>,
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
        if !(1..=64).contains(&self.factories.len())
            || !(1..=max).contains(&self.travel)
            || self.freight > max
            || self.credits > max
            || self.factories.iter().any(|f| {
                f.id.trim().is_empty()
                    || f.id.trim() != f.id
                    || f.id.len() > 256
                    || !ids.insert(&f.id)
                    || [f.batch, f.input, f.output, f.period]
                        .iter()
                        .any(|n| !(1..=max).contains(n))
                    || f.stock > max
                    || f.price > max
                    || f.output * f.price > max
            })
        {
            return Err("Invalid logistics plan or duplicate factory".into());
        }
        Ok(())
    }
    pub fn capacity(&self) -> u64 {
        self.factories.iter().map(|f| f.batch).max().unwrap_or(0) * 2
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
pub struct Shipment {
    pub destination: usize,
    pub departed: u64,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Ledger {
    pub plan: Plan,
    pub factories: Vec<Production>,
    pub shipment: Option<Shipment>,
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
    fn consistent(&self, workforce: &Workforce) -> bool {
        let cap = self.plan.capacity();
        let limit = 1_u64 << 53;
        let count = self.factories.len();
        if self.tick != workforce.tick()
            || count != self.plan.factories.len()
            || self.express > 2
            || self.priority.is_some_and(|i| i >= count)
            || self.reserve > cap
            || self.extracted >= limit
            || self.credits >= limit
            || self.spent >= limit
            || self.shipment.as_ref().is_some_and(|s| {
                s.destination >= count
                    || s.departed == 0
                    || s.departed > self.tick
                    || self.tick - s.departed >= self.plan.travel
            })
        {
            return false;
        }
        let mut income = 0u128;
        let mut loads = 0u128;
        let mut orders = 0u128;
        let mut assigned = 0u64;
        for (i, (p, r)) in self.factories.iter().zip(&self.plan.factories).enumerate() {
            let on_ship = self.shipment.as_ref().is_some_and(|s| s.destination == i);
            let eligible = !on_ship && p.stock <= r.threshold(self.plan.travel);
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
                || p.orders < u64::from(on_ship)
                || p.stock + p.consumed != r.stock + p.delivered
                || (p.orders - u64::from(on_ship)).checked_mul(r.batch) != Some(p.delivered)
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
        for (i, (p, r)) in self
            .factories
            .iter_mut()
            .zip(&self.plan.factories)
            .enumerate()
        {
            if p.stock <= r.threshold(self.plan.travel)
                && !self.shipment.as_ref().is_some_and(|s| s.destination == i)
            {
                p.requested.get_or_insert(self.tick);
            }
        }
    }

    fn depart(&mut self) {
        if self.remaining != 0 || self.shipment.is_some() || self.credits < self.plan.freight {
            return;
        }
        let mut queue = self
            .factories
            .iter()
            .enumerate()
            .filter_map(|(i, p)| p.requested.map(|t| (t, i)));
        let Some((_, oldest)) = queue.clone().min() else {
            return;
        };
        let preferred = self
            .priority
            .filter(|&i| self.factories[i].requested.is_some());
        let competing = preferred.is_some() && queue.nth(1).is_some();
        let fast = competing && self.express < 2;
        let target = if fast { preferred.unwrap() } else { oldest };
        let quantity = self.plan.factories[target].batch;
        if self.reserve < quantity {
            return;
        }
        self.express = if fast { self.express + 1 } else { 0 };
        self.reserve -= quantity;
        self.credits -= self.plan.freight;
        self.spent += self.plan.freight;
        self.shipment = Some(Shipment {
            destination: target,
            departed: self.tick,
        });
        self.factories[target].requested = None;
        self.factories[target].orders += 1;
    }
}

pub struct Logistics {
    state: Ledger,
    workers: Workforce,
}

impl Logistics {
    pub fn new(count: u32, seed: u32, plan: Plan) -> Result<Self, String> {
        plan.validate()?;
        let mut state = Ledger {
            credits: plan.credits,
            reserve: plan.capacity(),
            factories: plan
                .factories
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
            state,
            workers: Workforce::new(count, seed, "")?,
        })
    }
    pub fn restore(count: u32, seed: u32, plan: Plan, saved: &str) -> Result<Self, String> {
        if saved.is_empty() {
            return Self::new(count, seed, plan);
        }
        plan.validate()?;
        let (version, state, team): (u8, Ledger, String) =
            serde_json::from_str(saved).map_err(|_| "Invalid logistics checkpoint")?;
        if version != 1 || state.plan != plan || team.is_empty() {
            return Err("Logistics plan mismatch".into());
        }
        let workers = Workforce::new(count, seed, &team)?;
        if !state.consistent(&workers) {
            return Err("Inconsistent logistics checkpoint".into());
        }
        Ok(Self { state, workers })
    }
    pub fn snapshot(&self) -> String {
        serde_json::to_string(&(1u8, &self.state, self.workers.snapshot()))
            .expect("integer logistics state")
    }
    pub fn ledger(&self) -> &Ledger {
        &self.state
    }
    pub fn workers(&self) -> &Workforce {
        &self.workers
    }
    pub fn prioritize(&mut self, id: Option<&str>) -> Result<(), String> {
        self.state.priority = id
            .map(|id| {
                self.state
                    .plan
                    .factories
                    .iter()
                    .position(|f| f.id == id)
                    .ok_or("Unknown factory")
            })
            .transpose()?;
        Ok(())
    }

    pub fn prioritize_index(&mut self, index: Option<usize>) -> Result<(), String> {
        if index.is_some_and(|i| i >= self.state.factories.len()) {
            return Err("Unknown factory".into());
        }
        self.state.priority = index;
        Ok(())
    }

    /// A closure suspends new departures only. The destination and load
    /// selected at departure remain immutable through delivery and recovery.
    pub fn step(&mut self, closure: Option<u32>) {
        let s = &mut self.state;
        s.tick += 1;
        s.remaining = closure.unwrap_or_else(|| s.remaining.saturating_sub(1));
        if let Some(order) = &s.shipment
            && s.tick - order.departed == s.plan.travel
        {
            let i = order.destination;
            let quantity = s.plan.factories[i].batch;
            s.factories[i].stock += quantity;
            s.factories[i].delivered += quantity;
            s.shipment = None;
        }
        s.request();
        let cap = s.plan.capacity();
        let demanded = s
            .factories
            .iter()
            .zip(&s.plan.factories)
            .filter(|(p, r)| p.stock >= r.input)
            .count();
        self.workers.step([
            s.reserve < cap,
            s.shipment.is_some()
                || (s.remaining == 0
                    && s.credits >= s.plan.freight
                    && s.factories.iter().any(|p| p.requested.is_some())),
            demanded != 0,
        ]);
        let [gatherers, carriers, makers] = self.workers.staffing();
        let supply = (cap - s.reserve).min(u64::from(gatherers));
        s.reserve += supply;
        s.extracted += supply;
        // Split makers over sites that have inputs. Rotate any remainder
        // so a small crew can operate more than one plant.
        let mut slot = 0;
        for (p, r) in s.factories.iter_mut().zip(&s.plan.factories) {
            p.makers = 0;
            if p.stock >= r.input {
                let n = demanded as u32;
                p.makers = makers / n
                    + u32::from((slot + (s.tick % u64::from(n)) as u32) % n < makers % n);
                slot += 1;
                if p.makers > 0 && s.tick >= p.due {
                    p.stock -= r.input;
                    p.consumed += r.input;
                    p.produced += r.output;
                    s.credits += r.output * r.price;
                    p.due = s.tick + r.period;
                }
            }
            p.starved_ticks += u64::from(p.stock < r.input);
        }
        s.request();
        if carriers > 0 {
            s.depart();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn factories() -> Plan {
        Plan {
            credits: 60,
            freight: 2,
            travel: 210,
            factories: [("yard", 1, 16), ("mill", 2, 5)]
                .into_iter()
                .map(|(id, output, price)| Factory {
                    id: id.into(),
                    stock: 0,
                    input: 2,
                    output,
                    price,
                    batch: 6,
                    period: 60,
                })
                .collect(),
        }
    }

    fn run(priority: Option<&str>) -> Logistics {
        let mut sim = Logistics::new(100, 7104, factories()).unwrap();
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
                assert!(s.factories.iter().all(|p| p.requested == Some(0)));
            }
            if let Some(ship) = &s.shipment
                && ship.departed == tick
            {
                dispatches.push(ship.destination);
            }
            if tick == 451 {
                assert!(sim.workers().staffing()[2] > 0);
                assert_eq!(s.factories.iter().map(|p| p.delivered).sum::<u64>(), 6);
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
    fn shared_capacity_changes_output_and_revenue_without_starving_peers() {
        let a = run(Some("yard"));
        let b = run(Some("mill"));
        let balanced = run(None);
        for (sim, yard, mill) in [(&a, 9, 6), (&b, 3, 18), (&balanced, 6, 12)] {
            let s = sim.ledger();
            assert_eq!(
                [s.factories[0].produced, s.factories[1].produced],
                [yard, mill]
            );
            assert_eq!(s.spent, 10);
            assert_eq!(s.credits, 60 + yard * 16 + mill * 5 - 10);
        }
    }

    #[test]
    fn in_flight_commitment_survives_closure_reprioritization_and_save() {
        for count in [1, 6, 100, 1000, 10000] {
            let mut a = Logistics::new(count, 7104, factories()).unwrap();
            a.prioritize(Some("yard")).unwrap();
            for _ in 0..100 {
                a.step(None);
            }
            assert_eq!(a.ledger().shipment.as_ref().unwrap().destination, 0);
            a.prioritize(Some("mill")).unwrap();
            a.step(Some(120));
            let mut b = Logistics::restore(count, 7104, factories(), &a.snapshot()).unwrap();
            for tick in 102..=550 {
                a.step(None);
                b.step(None);
                assert!(a.ledger().consistent(a.workers()));
                if tick == 211 {
                    assert!(b.ledger().shipment.is_none());
                    assert_eq!(b.ledger().factories[0].delivered, 6);
                    assert_eq!(b.ledger().spent, 2);
                }
            }
            assert_eq!(a.snapshot(), b.snapshot());
            assert!(b.ledger().factories[1].orders > 0);
        }
    }

    #[test]
    fn validate_depot_cash_queue_and_carrier_before_restore() {
        let mut sim = Logistics::new(12, 42, factories()).unwrap();
        sim.step(None);
        let saved = sim.snapshot();
        let valid: serde_json::Value = serde_json::from_str(&saved).unwrap();
        for field in ["credits", "reserve", "spent", "tick", "express", "priority"] {
            let mut invalid = valid.clone();
            invalid[1][field] = serde_json::json!(123456);
            assert!(
                Logistics::restore(12, 42, factories(), &invalid.to_string()).is_err(),
                "{field}"
            );
        }
        for field in ["departed", "destination"] {
            let mut invalid = valid.clone();
            invalid[1]["shipment"][field] = serde_json::json!(1_000);
            assert!(Logistics::restore(12, 42, factories(), &invalid.to_string()).is_err());
        }
        let mut bad = factories();
        bad.factories[1].id = "yard".into();
        assert!(Logistics::new(12, 42, bad).is_err());
        let mut poor = factories();
        poor.credits = 1;
        let mut sim = Logistics::new(12, 42, poor).unwrap();
        sim.step(None);
        assert!(sim.ledger().shipment.is_none());
        assert_eq!(sim.ledger().spent, 0);
    }
}
