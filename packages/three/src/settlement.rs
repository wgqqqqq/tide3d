//! Fixed-size report, independent of the population and scene residency.
use tide3d::world::settlement::Settlement;
#[cfg(target_arch = "wasm32")]
use wasm_bindgen::prelude::*;

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub struct SettlementBatch(Settlement);

impl SettlementBatch {
    pub fn new(count: u32, seed: u32, config: &str, saved: &str) -> Result<Self, String> {
        Settlement::new(count, seed, config, saved).map(Self)
    }
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
impl SettlementBatch {
    pub fn observe(&self) -> Vec<f64> {
        let mut data = Vec::with_capacity(33);
        data.push(2.);
        data.extend(self.0.economy().observe());
        data.extend(self.0.workers().observe());
        data.push(self.0.remaining() as f64);
        let (elapsed, duration, bypass) = self.0.economy().shipment();
        data.extend([elapsed as f64, duration as f64, f64::from(bypass)]);
        data
    }
    pub fn step(&mut self, closure: i32, hire: bool) -> Result<Vec<f64>, String> {
        if closure < -1 {
            return Err("Invalid closure duration".into());
        }
        self.0.step(u32::try_from(closure).ok(), hire);
        Ok(self.observe())
    }
    pub fn snapshot(&self) -> String {
        self.0.snapshot()
    }
}
