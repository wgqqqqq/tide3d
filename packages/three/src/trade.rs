//! Fixed-step trade bridge. A single numeric packet covers the entire fleet.
use tide3d::world::trade::{Decision, Plan, Trade};
#[cfg(target_arch = "wasm32")]
use wasm_bindgen::prelude::*;

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub struct TradeBatch(Trade);

impl TradeBatch {
    pub fn new(config: &str, saved: &str) -> Result<Self, String> {
        let plan: Plan = config.parse()?;
        if saved.is_empty() {
            Trade::new(plan).map(Self)
        } else {
            Trade::restore(plan, saved).map(Self)
        }
    }
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
impl TradeBatch {
    pub fn observe(&self) -> Vec<f64> {
        let s = self.0.ledger();
        let mut data = Vec::with_capacity(9 + s.sites.len() * 13 + s.carriers.len() * 8);
        data.extend([
            2.,
            s.tick as f64,
            s.credits as f64,
            s.spent as f64,
            s.earned as f64,
            s.delivered as f64,
            s.decisions as f64,
            s.remaining as f64,
            s.priority.map_or(-1., |i| i as f64),
        ]);
        for (m, p) in s.sites.iter().zip(&s.plan.sites) {
            let (decision, price, volume) = m.quote(p.target, s.plan.price);
            data.extend([
                m.stock as f64,
                price as f64,
                m.incoming as f64,
                m.delivered as f64,
                m.consumed as f64,
                m.produced as f64,
                m.shortage as f64,
                m.orders as f64,
                m.cash as f64,
                match decision {
                    Decision::Buy => 1.,
                    Decision::Hold => 0.,
                    Decision::Sell => 2.,
                },
                m.sold as f64,
                m.reserved as f64,
                volume as f64,
            ]);
        }
        for carrier in &s.carriers {
            data.extend([
                carrier.from as f64,
                carrier.to() as f64,
                carrier.quantity() as f64,
                carrier.trip.map_or(0, |trip| s.tick - trip.departed) as f64,
                carrier.trips as f64,
                carrier.spent as f64,
                carrier.earned as f64,
                carrier.price() as f64,
            ]);
        }
        data
    }
    pub fn step(&mut self, closure: i32, priority: i32) -> Result<Vec<f64>, String> {
        if closure < -1 {
            return Err("Invalid closure duration".into());
        }
        match priority {
            -2 => {}
            -1 => self.0.prioritize(None)?,
            n => {
                let id = self
                    .0
                    .ledger()
                    .plan
                    .sites
                    .get(n as usize)
                    .ok_or("Unknown priority site")?
                    .id
                    .clone();
                self.0.prioritize(Some(&id))?;
            }
        }
        self.0.step(u32::try_from(closure).ok());
        Ok(self.observe())
    }
    pub fn snapshot(&self) -> String {
        self.0.snapshot()
    }
}
