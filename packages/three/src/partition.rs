//! Stateless cell-view transitions shared by QuickJS and Wasm.
use tide3d::world::{CellDetail, CellView, PartitionIndex};
#[cfg(target_arch = "wasm32")]
use wasm_bindgen::prelude::*;

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub struct PartitionBatch(PartitionIndex);

impl PartitionBatch {
    pub fn new(config: &[f64], points: &[f64]) -> Result<Self, &'static str> {
        let &[size, x, z] = config else {
            return Err("Expected cell size and XZ origin");
        };
        let (points, tail) = points.as_chunks::<2>();
        if !tail.is_empty() {
            return Err("Expected XZ partition points");
        }
        PartitionIndex::new(size, [x, z], points).map(Self)
    }

    fn view(&self, &[x, z, near, far]: &[f64; 4]) -> Result<CellView, &'static str> {
        let radius = |r: f64| {
            if f64::from(r as u8) != r {
                return Err("Expected a partition radius in 0..=255");
            }
            Ok(r as u8)
        };
        let near = if near == -1. {
            None
        } else {
            Some(radius(near)?)
        };
        self.0.view([x, z], near, radius(far)?)
    }

    // Only changed cells cross the boundary. Previous view is omitted on
    // first mount. The caller can retry after a failed construction.
    pub fn changes(&self, packet: &[f64]) -> Result<Vec<f64>, &'static str> {
        let (views, tail) = packet.as_chunks::<4>();
        if !tail.is_empty() || !(1..=2).contains(&views.len()) {
            return Err("Expected one or two partition views");
        }
        let next = self.view(&views[0])?;
        let prev = views.get(1).map(|v| self.view(v)).transpose()?;
        let mut out = Vec::new();
        self.0.changes(prev, next, |cell, tier, items| {
            let detail = match tier {
                None => 0.,
                Some(CellDetail::Near) => 1.,
                Some(CellDetail::Far) => 2.,
            };
            out.extend([
                f64::from(cell.x),
                f64::from(cell.z),
                detail,
                items.len() as f64,
            ]);
            out.extend(items.iter().map(|&i| i as f64));
        });
        Ok(out)
    }
}

#[cfg(target_arch = "wasm32")]
#[wasm_bindgen]
impl PartitionBatch {
    pub fn plan(&self, packet: &[f64]) -> Result<Vec<f64>, JsValue> {
        self.changes(packet).map_err(JsValue::from_str)
    }
}
