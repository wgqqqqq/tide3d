//! One source, one consumer and a carrier with two possible routes.
//! The fixed-step simulation owns inventories, in-flight goods and payments.
//! Region visibility and presentation have no effect on its progress.

use serde::{Deserialize, Serialize};

/// Quantities and currency are integers. Durations are in 60 Hz ticks.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Recipe {
    pub stock: u64,
    pub reserve: u64,
    pub capacity: u64,
    pub batch: u64,
    pub input: u64,
    pub output: u64,
    pub period: u64,
    pub travel: u64,
    pub detour: u64,
    pub hire_cost: u64,
    pub freight: u64,
    pub price: u64,
    pub credits: u64,
}

impl Recipe {
    fn validate(self) -> Result<(), String> {
        let positive = [
            self.capacity,
            self.batch,
            self.input,
            self.output,
            self.period,
            self.travel,
            self.detour,
        ];
        let nonnegative = [
            self.stock,
            self.reserve,
            self.hire_cost,
            self.freight,
            self.price,
            self.credits,
        ];
        if positive.contains(&0)
            || positive
                .iter()
                .chain(nonnegative.iter())
                .any(|&n| n > 1_000_000)
            || self.stock > self.capacity
            || self.reserve > self.capacity
            || self.input > self.capacity
            || self.batch > self.capacity
            || self.output * self.price > 1_000_000
        {
            return Err("Invalid economy recipe, inventory, cost or duration".into());
        }
        Ok(())
    }

    /// Replenish when stock covers at most one trip on the slower route.
    fn reorder(self) -> u64 {
        (self.input * self.travel.max(self.detour).div_ceil(self.period)).min(self.capacity - 1)
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Shipment {
    quantity: u64,
    departure: u64,
    detour: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Ledger {
    version: u8,
    recipe: Recipe,
    tick: u64,
    stock: u64,
    reserve: u64,
    shipment: Option<Shipment>,
    produced: u64,
    credits: u64,
    delivered: u64,
    trips: u64,
    detours: u64,
    starved_ticks: u64,
    hired: bool,
    spent: u64,
    extracted: u64,
    consumed: u64,
    next_production: u64,
}

/// A retained supply chain. Save the whole chain together, even if its
/// consumer or its source is in a region without a rendered representation.
#[derive(Debug, Clone)]
pub struct Economy(Ledger);

impl Economy {
    pub fn from_recipe(recipe: Recipe) -> Result<Self, String> {
        recipe.validate()?;
        Ok(Self(Ledger {
            version: 1,
            recipe,
            tick: 0,
            stock: recipe.stock,
            reserve: recipe.reserve,
            shipment: None,
            produced: 0,
            credits: recipe.credits,
            delivered: 0,
            trips: 0,
            detours: 0,
            starved_ticks: 0,
            hired: false,
            spent: 0,
            extracted: 0,
            consumed: 0,
            next_production: recipe.period,
        }))
    }

    /// Accept JSON only at the configuration and checkpoint boundaries.
    pub fn new(config: &str, saved: &str) -> Result<Self, String> {
        let recipe: Recipe = serde_json::from_str(config)
            .map_err(|e| format!("Invalid economy configuration: {e}"))?;
        Self::restore(recipe, saved)
    }

    pub fn tick(&self) -> u64 {
        self.0.tick
    }

    pub fn restore(recipe: Recipe, saved: &str) -> Result<Self, String> {
        if saved.is_empty() {
            return Self::from_recipe(recipe);
        }
        recipe.validate()?;
        let ledger: Ledger =
            serde_json::from_str(saved).map_err(|e| format!("Invalid economy checkpoint: {e}"))?;
        if ledger.version != 1 || ledger.recipe != recipe || !ledger.consistent() {
            return Err("Economy checkpoint does not match recipe or ledger".into());
        }
        Ok(Self(ledger))
    }

    pub fn snapshot(&self) -> String {
        serde_json::to_string(&self.0).expect("integer ledger can be serialized")
    }

    /// Job requests in source, carrier, consumer order. The carrier shift
    /// stays active until arrival, including for a route closed en route.
    /// A crew change never delays or duplicates an accepted order.
    pub fn needs(&self, blocked: bool) -> [bool; 3] {
        let s = &self.0;
        [
            s.reserve < s.recipe.capacity,
            s.shipment.is_some() || s.can_dispatch(blocked),
            s.stock >= s.recipe.input,
        ]
    }

    /// Elapsed ticks, duration and route of the current shipment. An empty
    /// carrier has zero duration. The original route stays fixed after departure.
    pub fn shipment(&self) -> (u64, u64, bool) {
        match self.0.shipment {
            Some(order) => (
                self.0.tick - order.departure,
                self.0.duration(order),
                order.detour,
            ),
            None => (0, 0, false),
        }
    }

    /// Advance a fully staffed chain.
    pub fn step(&mut self, blocked: bool, hire: bool) -> [f64; 16] {
        self.step_with(blocked, hire, [1, 3, 1])
    }

    /// One worker enables each facility. A carrier crew of three can move a
    /// full batch. The output rate never scales with the total population.
    pub fn step_with(&mut self, blocked: bool, hire: bool, workers: [u32; 3]) -> [f64; 16] {
        let s = &mut self.0;
        let r = s.recipe;
        s.tick += 1;

        if hire && !s.hired && s.credits >= r.hire_cost {
            s.hired = true;
            s.spend(r.hire_cost);
        }

        if let Some(order) = s.shipment
            && s.tick - order.departure == s.duration(order)
        {
            s.shipment = None;
            s.stock += order.quantity;
            s.delivered += order.quantity;
        }

        if workers[0] != 0 && s.tick.is_multiple_of(r.period) {
            let units = r.input.min(r.capacity - s.reserve);
            s.reserve += units;
            s.extracted += units;
        }

        // A stalled consumer may restart as soon as inputs arrive. Missed
        // cycles never accrue as future production or income.
        if workers[2] != 0 && s.tick >= s.next_production && s.stock >= r.input {
            s.stock -= r.input;
            s.consumed += r.input;
            s.produced += r.output;
            s.credits += r.output * r.price;
            s.next_production = s.tick + r.period;
        }
        if s.stock < r.input {
            s.starved_ticks += 1;
        }

        if workers[1] != 0 && s.can_dispatch(blocked) {
            let lift = (u64::from(workers[1].min(3)) * r.batch).div_ceil(3);
            let quantity = lift.min(s.reserve).min(r.capacity - s.stock);
            s.reserve -= quantity;
            if blocked {
                s.detours += 1;
                s.spend(r.freight);
            }
            s.trips += 1;
            s.shipment = Some(Shipment {
                quantity,
                departure: s.tick,
                detour: blocked,
            });
        }
        self.observe()
    }

    /// Tick, stock, reserve, cargo, output, credits, quote, delivered units,
    /// departures, alternative departures, starvation ticks, stalled, hired,
    /// expenditure, extraction and consumption. The input quote reflects
    /// unmet demand. Finished products sell at the contract price.
    pub fn observe(&self) -> [f64; 16] {
        let s = &self.0;
        let r = s.recipe;
        let cargo = s.shipment.map_or(0, |o| o.quantity);
        let target = (r.reorder() + r.batch).min(r.capacity);
        let shortage = target.saturating_sub(s.stock + cargo);
        let quote = r.price + (r.price * shortage).div_ceil(target);
        [
            s.tick,
            s.stock,
            s.reserve,
            cargo,
            s.produced,
            s.credits,
            quote,
            s.delivered,
            s.trips,
            s.detours,
            s.starved_ticks,
            u64::from(s.stock < r.input),
            u64::from(s.hired),
            s.spent,
            s.extracted,
            s.consumed,
        ]
        .map(|value| value as f64)
    }
}

impl Ledger {
    fn duration(&self, order: Shipment) -> u64 {
        if order.detour {
            self.recipe.detour
        } else {
            self.recipe.travel
        }
    }

    fn can_dispatch(&self, blocked: bool) -> bool {
        self.shipment.is_none()
            && self.reserve != 0
            && self.stock <= self.recipe.reorder()
            && (!blocked || (self.hired && self.credits >= self.recipe.freight))
    }

    fn spend(&mut self, cost: u64) {
        self.credits -= cost;
        self.spent += cost;
    }

    /// Check capacities, cargo ownership, recipe ratios, and both account
    /// balances before accepting any persisted counters from an external file.
    fn consistent(&self) -> bool {
        let r = self.recipe;
        let s = self;
        if [
            s.tick,
            s.produced,
            s.credits,
            s.delivered,
            s.trips,
            s.detours,
            s.starved_ticks,
            s.spent,
            s.extracted,
            s.consumed,
            s.next_production,
        ]
        .into_iter()
        .any(|x| x >= 1 << 53)
            || s.stock > r.capacity
            || s.reserve > r.capacity
        {
            return false;
        }
        let cargo = match s.shipment {
            None => 0,
            Some(order) => {
                if order.departure == 0
                    || order.departure > s.tick
                    || s.tick - order.departure >= self.duration(order)
                    || order.quantity == 0
                    || order.quantity > r.batch
                    || (order.detour && s.detours == 0)
                    || (!order.detour && s.trips <= s.detours)
                {
                    return false;
                }
                order.quantity
            }
        };
        let cycles = s.consumed / r.input;
        let received = s.trips.saturating_sub(u64::from(cargo != 0));
        s.starved_ticks <= s.tick
            && s.detours <= s.trips
            && s.trips <= s.tick
            && (s.hired || s.detours == 0)
            && s.stock + cargo <= r.capacity
            && s.delivered >= received
            && s.delivered <= received.saturating_mul(r.batch)
            && s.stock + s.consumed == r.stock + s.delivered
            && s.reserve + cargo + s.delivered == r.reserve + s.extracted
            && s.extracted <= (s.tick / r.period).saturating_mul(r.input)
            && s.consumed.is_multiple_of(r.input)
            && cycles <= s.tick / r.period
            && cycles.checked_mul(r.output) == Some(s.produced)
            && s.next_production >= r.period
            && s.next_production <= s.tick + r.period
            && s.next_production - r.period >= cycles * r.period
            && (cycles != 0 || s.next_production == r.period)
            && s.detours
                .checked_mul(r.freight)
                .and_then(|f| f.checked_add(u64::from(s.hired) * r.hire_cost))
                == Some(s.spent)
            && s.produced
                .checked_mul(r.price)
                .and_then(|p| p.checked_add(r.credits))
                == Some(s.credits + s.spent)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const CONFIG: &str = r#"{"stock":14,"reserve":16,"capacity":24,"batch":8,
        "input":2,"output":1,"period":60,"travel":60,"detour":84,
        "hireCost":20,"freight":2,"price":8,"credits":60}"#;

    fn recipe() -> Recipe {
        serde_json::from_str(CONFIG).unwrap()
    }

    // Assign only requested jobs. A hire opens transport on the following tick,
    // and a delivery to an idle consumer makes production possible next tick.
    fn run(e: &mut Economy, blocked: bool, hire: bool) -> [f64; 16] {
        let jobs = e.needs(blocked).map(|needed| if needed { 3 } else { 0 });
        let row = e.step_with(blocked, hire, jobs);
        assert!(e.0.consistent());
        row
    }

    #[test]
    fn closure_stops_output_and_hiring_recovers_before_reopening() {
        let mut world = Economy::new(CONFIG, "").unwrap();
        for t in 1..=510 {
            run(&mut world, t >= 120, false);
        }
        assert_eq!(world.0.produced, 7);
        assert_eq!(world.0.consumed, 14);
        assert_eq!(world.0.delivered, 0);
        assert_eq!(world.0.stock, 0);
        assert_eq!(world.observe()[6], 16.);
        assert_eq!(world.observe()[11], 1.);
        let mut wait = world.clone();
        run(&mut world, true, true);
        assert_eq!(world.0.spent, 20);
        assert_eq!(world.shipment(), (0, 0, false));
        let sent = run(&mut world, true, true);
        assert_eq!(world.shipment(), (0, 84, true));
        assert_eq!(sent[3], 8.);
        assert_eq!(world.0.spent, 22);
        assert!(sent[6] < 16.);
        let mut resumed = Economy::new(CONFIG, &world.snapshot()).unwrap();
        for t in 513..=720 {
            let live = run(&mut world, true, false);
            assert_eq!(run(&mut resumed, true, false), live);
            assert_eq!(world.shipment(), resumed.shipment());
            if t == 595 {
                assert_eq!(world.shipment(), (83, 84, true));
                assert_eq!(world.0.delivered, 0);
                assert_eq!(world.0.produced, 7);
            } else if t == 596 {
                assert_eq!(world.0.delivered, 8);
                assert_eq!(world.0.produced, 7);
            } else if t == 597 {
                assert_eq!(world.0.produced, 8);
            }
        }
        assert_eq!(world.snapshot(), resumed.snapshot());
        for _ in 511..=720 {
            run(&mut wait, true, false);
        }
        assert_eq!(wait.0.produced, 7);
        assert!(wait.0.starved_ticks > world.0.starved_ticks);
        for _ in 0..62 {
            run(&mut wait, false, false);
        }
        assert_eq!(wait.0.produced, 8);
        assert_eq!(wait.0.spent, 0);
        assert!(!wait.0.hired);
    }

    #[test]
    fn carrier_demand_tracks_the_whole_trip_even_when_the_route_closes() {
        let mut e = Economy::from_recipe(Recipe {
            stock: 0,
            ..recipe()
        })
        .unwrap();
        assert!(!e.needs(true)[1]);
        assert!(e.needs(false)[1]);
        run(&mut e, false, false);
        for elapsed in 0..60 {
            assert_eq!(e.shipment(), (elapsed, 60, false));
            assert!(e.needs(true)[1]);
            run(&mut e, true, false);
            assert_eq!(e.0.trips, 1);
        }
        assert_eq!(e.0.delivered, 8);
        assert_eq!(e.0.spent, 0);
        assert_eq!(e.shipment(), (0, 0, false));
        assert!(!e.needs(true)[1]);
    }

    #[test]
    fn staffing_and_balances_gate_orders_and_facilities() {
        let r = Recipe {
            stock: 0,
            reserve: 0,
            credits: 19,
            ..recipe()
        };
        let mut e = Economy::from_recipe(r).unwrap();
        for _ in 0..60 {
            e.step_with(true, true, [0, 0, 0]);
        }
        assert!(!e.0.hired);
        assert_eq!(e.0.spent, 0);
        assert_eq!(e.0.reserve, 0);
        for _ in 0..180 {
            e.step_with(false, false, [1, 0, 1]);
        }
        assert_eq!(e.0.reserve, 6);
        assert_eq!(e.0.trips, 0);
        for (n, units) in [(1, 3), (2, 6), (3, 6), (10000, 6)] {
            assert_eq!(
                e.clone().step_with(false, false, [0, n, 0])[3],
                units as f64
            );
        }
        // An accepted order still arrives on schedule after the road closes.
        e.step_with(false, false, [0, 1, 0]);
        for _ in 0..60 {
            e.step_with(true, false, [0, 0, 0]);
        }
        assert_eq!(e.0.delivered, 3);
        assert_eq!(e.0.stock, 3);
        assert_eq!(e.0.produced, 0);
        assert_eq!(e.0.trips, 1);
        e.step_with(true, false, [0, 0, 1]);
        assert_eq!(e.0.produced, 1);
        assert_eq!(e.0.stock, 1);
        assert_eq!(e.0.credits, 27);
        let mut poor = Economy::from_recipe(Recipe {
            credits: 21,
            stock: 0,
            ..recipe()
        })
        .unwrap();
        poor.step(true, true);
        assert!(poor.0.hired && poor.0.shipment.is_none());
        assert_eq!(poor.0.credits, 1);
        poor.step(false, true);
        assert_eq!(poor.0.trips, 1);
        assert_eq!(poor.0.spent, 20);
    }

    #[test]
    fn different_conversion_ratio_conserves_goods_and_receipts_after_repeated_restores() {
        let r = Recipe {
            stock: 12,
            reserve: 18,
            batch: 9,
            input: 3,
            output: 2,
            period: 75,
            travel: 42,
            detour: 72,
            hire_cost: 12,
            freight: 3,
            price: 6,
            credits: 40,
            capacity: 24,
        };
        let config = serde_json::to_string(&r).unwrap();
        let mut e = Economy::from_recipe(r).unwrap();
        for t in 1..=7200 {
            let row = run(&mut e, (120..=900).contains(&t), t == 410);
            assert_eq!(row[1] + row[2] + row[3] + row[15], 30. + row[14]);
            assert_eq!(row[4] * 3., row[15] * 2.);
            assert_eq!(row[5] + row[13], 40. + 6. * row[4]);
            if t % 127 == 0 {
                e = Economy::new(&config, &e.snapshot()).unwrap();
            }
        }
        assert!(e.0.produced > 100 && e.0.trips > e.0.detours && e.0.detours > 0);
        assert!(e.0.extracted > 100);
    }

    #[test]
    fn reject_invalid_recipes_and_inconsistent_checkpoints() {
        for invalid in [
            Recipe {
                period: 0,
                ..recipe()
            },
            Recipe {
                capacity: 5,
                ..recipe()
            },
            Recipe {
                output: u64::MAX,
                ..recipe()
            },
        ] {
            assert!(Economy::from_recipe(invalid).is_err());
        }
        let mut e = Economy::new(CONFIG, "").unwrap();
        for _ in 0..310 {
            e.step(false, false);
        }
        let saved = e.snapshot();
        assert!(Economy::new(&CONFIG.replace(":14", ":13"), &saved).is_err());
        assert_eq!(Economy::new(CONFIG, &saved).unwrap().observe(), e.observe());
        let valid: serde_json::Value = serde_json::from_str(&saved).unwrap();
        for (key, bad) in [
            ("stock", json!(9)),
            ("credits", json!(0)),
            ("produced", json!(u64::MAX)),
            ("nextProduction", json!(0)),
            ("shipment", serde_json::Value::Null),
        ] {
            let mut data = valid.clone();
            data[key] = bad;
            assert!(Economy::new(CONFIG, &data.to_string()).is_err(), "{key}");
        }
        let mut stale = valid;
        stale["shipment"]["departure"] = json!(1);
        assert!(Economy::new(CONFIG, &stale.to_string()).is_err());
    }
}
