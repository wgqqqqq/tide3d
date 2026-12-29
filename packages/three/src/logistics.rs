//! One fixed-step command and aggregate report per logistics network.
use tide3d::world::logistics::Logistics;
#[cfg(target_arch = "wasm32")]
use wasm_bindgen::prelude::*;

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub struct LogisticsBatch(Logistics);

impl LogisticsBatch {
    pub fn new(count: u32, seed: u32, config: &str, saved: &str) -> Result<Self, String> {
        Logistics::restore(count, seed, config.parse()?, saved).map(Self)
    }
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
impl LogisticsBatch {
    pub fn observe(&self) -> Vec<f64> {
        let s = self.0.ledger();
        let mut data = Vec::with_capacity(23 + s.sites.len() * 9);
        data.push(2.);
        data.extend(self.0.workers().observe());
        data.extend([
            s.credits as f64,
            s.spent as f64,
            s.reserve as f64,
            s.extracted as f64,
            s.remaining as f64,
            s.priority.map_or(-1., |i| i as f64),
        ]);
        if let Some(order) = &s.shipment {
            data.extend([
                order.terms as f64,
                order.quantity as f64,
                (s.tick - order.departed) as f64,
                order.duration as f64,
            ]);
        } else {
            data.extend([-1., 0., 0., 0.]);
        }
        for (p, r) in s.sites.iter().zip(&s.plan.sites) {
            data.extend([
                p.stock as f64,
                p.produced as f64,
                p.consumed as f64,
                p.delivered as f64,
                p.orders as f64,
                p.starved_ticks as f64,
                p.makers as f64,
                f64::from(p.stock < r.input),
                f64::from(p.requested.is_some()),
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
            n => self.0.prioritize_index(Some(n as usize))?,
        }
        self.0.step(u32::try_from(closure).ok());
        Ok(self.observe())
    }
    pub fn snapshot(&self) -> String {
        self.0.snapshot()
    }
}
