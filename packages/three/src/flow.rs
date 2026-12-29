//! One retained Rust simulation, a variable-length view and optional instance transforms.
use crate::{Instance, InstanceSource, Mat4};
use tide3d::world::{flow::Flow, path::SampledPath};
#[cfg(target_arch = "wasm32")]
use wasm_bindgen::prelude::*;

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub struct FlowBatch {
    flow: Flow,
    length: f64,
    path: Option<SampledPath>,
    count: usize,
    view: (f64, f64, usize),
}

impl FlowBatch {
    pub fn new(options: &[f64], agents: &[f64]) -> Result<Self, String> {
        let flow = Flow::new(options, agents)?;
        Ok(Self {
            flow,
            length: options[0],
            path: None,
            count: agents.len() / 4,
            view: (0., options[0], agents.len() / 4),
        })
    }
    pub fn bind_path(&mut self, tangent_step: f64, xyz: &[f64]) -> Result<(), String> {
        self.path = Some(SampledPath::new(self.length, tangent_step, xyz)?);
        Ok(())
    }
    fn projected(
        &self,
        start: f64,
        span: f64,
        mut emit: impl FnMut([f32; 16]),
    ) -> Result<(), String> {
        let path = self
            .path
            .as_ref()
            .ok_or("Bind a path before projecting instances")?;
        for row in self.flow.visible_rows(start, span) {
            emit(path.matrix(row[1], row[2])?);
        }
        Ok(())
    }
    pub fn transforms(&self, start: f64, span: f64) -> Result<Vec<f32>, String> {
        let mut result = Vec::new();
        if span >= self.length {
            result.reserve(self.count * 16);
        }
        self.projected(start, span, |matrix| result.extend(matrix))?;
        Ok(result)
    }
    pub fn update_bound(
        &mut self,
        advance: bool,
        closed: bool,
        start: f64,
        span: f64,
    ) -> Result<Vec<f64>, String> {
        if self.path.is_none() || !start.is_finite() || !span.is_finite() || span < 0. {
            return Err("Expected a bound path and finite flow view".into());
        }
        if advance {
            self.flow.step(closed);
        }
        let n = if span >= self.length {
            self.count
        } else {
            self.flow.visible_rows(start, span).count()
        };
        self.view = (start, span, n);
        let mut summary = Vec::with_capacity(6);
        summary.extend(self.flow.summary());
        summary.push(n as f64);
        Ok(summary)
    }
}

impl InstanceSource for FlowBatch {
    fn visible_count(&self) -> usize {
        self.view.2
    }
    fn write_dense(
        &self,
        output: &mut Vec<Instance>,
        color: [u8; 4],
        root: Option<Mat4>,
    ) -> Result<(), String> {
        output.clear();
        output.reserve(self.view.2);
        self.projected(self.view.0, self.view.1, |row| {
            let matrix = root.map_or(row, |m| (m * Mat4::from_cols_array(&row)).to_cols_array());
            output.push(Instance { matrix, color });
        })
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
    #[wasm_bindgen(js_name=advanceBound)]
    pub fn advance_bound(
        &mut self,
        advance: bool,
        closed: bool,
        start: f64,
        span: f64,
    ) -> Result<Vec<f64>, JsValue> {
        self.update_bound(advance, closed, start, span)
            .map_err(tide3d::platform::browser::error)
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bound_path_draw_matches_copy_on_slopes_and_wrapping_windows() {
        let mut flow = FlowBatch::new(
            &[100., 2., 4., 3., 1., 40., 60., 1.],
            &[5., -1., 10., 0., 50., -1., 8., 0.],
        )
        .unwrap();
        assert!(flow.update_bound(true, false, 0., 100.).is_err());
        flow.bind_path(1., &[0., 0., 0., 0., 4., -25., 25., 10., -25., 25., 2., 0.])
            .unwrap();
        assert!(flow.update_bound(true, false, f64::NAN, 100.).is_err());
        assert_eq!(flow.observe(0., 0.)[0], 0.);
        let mut dense = Vec::new();
        let mut root = Mat4::IDENTITY;
        root.w_axis.y = 7.;
        let color = [255, 255, 255, 2];
        for (i, (start, span)) in [(0., 100.), (-8., 20.), (0., 0.), (0., 100.)]
            .into_iter()
            .enumerate()
        {
            let report = flow.update_bound(true, false, start, span).unwrap();
            assert_eq!(report.len(), 6);
            assert_eq!(report[0], (i + 1) as f64);
            let expected = flow.transforms(start, span).unwrap();
            assert_eq!(flow.visible_count(), expected.len() / 16);
            assert_eq!(report[5] as usize, flow.visible_count());
            assert!(!flow.write_planar(&mut Vec::new()));
            flow.write_dense(&mut dense, color, None).unwrap();
            assert_eq!(
                dense.iter().flat_map(|x| x.matrix).collect::<Vec<_>>(),
                expected
            );
            flow.write_dense(&mut dense, color, Some(root)).unwrap();
            for (x, row) in dense.iter().zip(expected.as_chunks::<16>().0) {
                assert_eq!(x.matrix[13], row[13] + 7.);
                assert_eq!(x.color, color);
            }
        }
    }
}
