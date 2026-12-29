//! One retained world and one typed-array readback per fixed step.
use tide3d::world::traffic::{HEADER, Layout, Traffic};
#[cfg(target_arch = "wasm32")]
use wasm_bindgen::prelude::*;

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub struct TrafficBatch(Traffic);

impl TrafficBatch {
    pub fn new(options: &[f64], saved: &[u32]) -> Result<Self, String> {
        let &[1., count, x, y, z, scale, columns] = options else {
            return Err("Invalid traffic packet".into());
        };
        if count.fract() != 0. || count < 0. || columns.fract() != 0. {
            return Err("Invalid traffic count or layout".into());
        }
        let mut batch = Traffic::new(
            count as usize,
            Layout {
                origin: [x, y, z],
                scale,
                pairs_per_row: columns as u32,
            },
        )?;
        if !saved.is_empty() {
            batch.restore(saved)?;
        }
        Ok(Self(batch))
    }
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
impl TrafficBatch {
    pub fn step(&mut self, closed: bool) -> Vec<f32> {
        self.0.step(closed);
        self.observe()
    }
    pub fn observe(&self) -> Vec<f32> {
        let mut out = vec![0.; HEADER + self.0.count() * 16];
        // Integer header and f32 matrices share the same allocation.
        out[..HEADER].copy_from_slice(&self.0.header().map(f32::from_bits));
        self.0
            .matrices(&mut out[HEADER..])
            .expect("exact traffic buffer");
        out
    }
    pub fn snapshot(&self) -> Vec<u32> {
        self.0.snapshot()
    }
}
