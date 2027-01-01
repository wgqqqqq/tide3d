//! JSON is limited to creation and checkpoints. Each fixed-step observation
//! carries one authoritative pose or borrows a named network for the whole fleet.
use tide3d::world::delivery::Delivery;
#[cfg(target_arch = "wasm32")]
use wasm_bindgen::prelude::*;

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub struct DeliveryLedger(Delivery);

impl DeliveryLedger {
    pub fn new(config: &str, saved: &str) -> Result<Self, String> {
        Delivery::new(config, saved).map(Self)
    }
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
impl DeliveryLedger {
    pub fn observe(
        &mut self,
        tick: f64,
        order: &str,
        carrier: &str,
        x: f64,
        z: f64,
    ) -> Result<bool, String> {
        if tick.fract() != 0. || !(1.0..=9_007_199_254_740_991.).contains(&tick) {
            return Err("Expected a positive safe integer delivery tick".into());
        }
        self.0.observe(tick as u64, order, carrier, x, z)
    }

    #[cfg_attr(target_arch = "wasm32", wasm_bindgen(js_name = observeNetwork))]
    pub fn observe_network(
        &mut self,
        network: &crate::network::NetworkBatch,
    ) -> Result<usize, String> {
        self.0.observe_fleet(&network.world)
    }

    pub fn stock(&self, site: &str) -> Result<f64, String> {
        self.0.stock(site).map(|n| n as f64)
    }

    /// Zero is reserved for pending orders. Fixed steps start at one.
    pub fn arrival(&self, order: &str) -> Result<f64, String> {
        self.0.arrival(order).map(|tick| tick.unwrap_or(0) as f64)
    }

    #[cfg_attr(target_arch = "wasm32", wasm_bindgen(js_name = assertAt))]
    pub fn validate_at(&self, tick: f64) -> Result<(), String> {
        if tick.fract() != 0. || !(0.0..=9_007_199_254_740_991.).contains(&tick) {
            return Err("Expected a safe nonnegative delivery tick".into());
        }
        self.0.validate_at(tick as u64)
    }

    pub fn snapshot(&self) -> String {
        self.0.snapshot()
    }
}
