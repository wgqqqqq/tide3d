//! One retained Rust simulation, a variable-length view and optional instance transforms.
use tide3d::world::{flow::Flow, path::SampledPath};
#[cfg(target_arch = "wasm32")]
use wasm_bindgen::prelude::*;

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub struct FlowBatch {
    flow: Flow,
    length: f64,
    path: Option<SampledPath>,
}

impl FlowBatch {
    pub fn new(options: &[f64], agents: &[f64]) -> Result<Self, String> {
        let flow = Flow::new(options, agents)?;
        Ok(Self {
            flow,
            length: options[0],
            path: None,
        })
    }
    pub fn bind_path(&mut self, tangent_step: f64, xyz: &[f64]) -> Result<(), String> {
        self.path = Some(SampledPath::new(self.length, tangent_step, xyz)?);
        Ok(())
    }
    pub fn transforms(&self, start: f64, span: f64) -> Result<Vec<f32>, String> {
        let path = self
            .path
            .as_ref()
            .ok_or("Bind a path before projecting instances")?;
        let rows = self.flow.read(start, span);
        let mut result = Vec::with_capacity((rows.len() - 5) / 6 * 16);
        for row in rows[5..].as_chunks::<6>().0 {
            result.extend_from_slice(&path.matrix(row[1], row[2])?);
        }
        Ok(result)
    }
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
impl FlowBatch {
    pub fn step(&mut self, closed: bool, start: f64, span: f64) -> Vec<f64> {
        self.flow.step(closed);
        self.observe(start, span)
    }
    pub fn observe(&self, start: f64, span: f64) -> Vec<f64> {
        self.flow.read(start, span)
    }
    #[cfg(target_arch = "wasm32")]
    #[wasm_bindgen(js_name = bindPath)]
    pub fn bind(&mut self, tangent_step: f64, xyz: &[f64]) -> Result<(), JsValue> {
        self.bind_path(tangent_step, xyz)
            .map_err(tide3d::platform::browser::error)
    }
    #[cfg(target_arch = "wasm32")]
    pub fn matrices(&self, start: f64, span: f64) -> Result<Vec<f32>, JsValue> {
        self.transforms(start, span)
            .map_err(tide3d::platform::browser::error)
    }
}
