//! Shared QuickJS and Wasm adapter. v1 program: [1, input count, (op, a, b)*].
//! A second array selects the result node of each output.
use crate::scalar;
#[cfg(target_arch = "wasm32")]
use wasm_bindgen::prelude::*;

const LIMIT: usize = 1_000_000;

mod poses;
pub use poses::{PoseLookup, pose, with_poses};

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub struct BehaviorGraph {
    graph: tide3d::BehaviorGraph,
    output_count: usize,
    poses: Option<poses::Bindings>,
}

impl BehaviorGraph {
    pub fn new(program: &[f64], outputs: &[u32]) -> Result<Self, &'static str> {
        let [1., count, code @ ..] = program else {
            return Err("Expected a v1 behavior graph program");
        };
        if !(1..=LIMIT).contains(&outputs.len()) {
            return Err("Invalid behavior output count");
        }
        let input_count =
            scalar::index(*count, LIMIT + 1).map_err(|_| "Invalid behavior input count")?;
        let ops = scalar::decode(code, LIMIT)?;
        let nodes = outputs.iter().map(|&i| i as usize).collect();
        Ok(Self {
            graph: tide3d::BehaviorGraph::new(ops, nodes, input_count)?,
            output_count: outputs.len(),
            poses: None,
        })
    }

    /// Register native destinations before the first publication. No output
    /// can change destination while the graph is live.
    pub fn configure_poses(&mut self, rows: &[f64]) -> Result<Vec<u32>, &'static str> {
        if self.poses.is_some() || self.graph.output(0).is_some() {
            return Err("Cannot reconfigure a live behavior graph");
        }
        let (bindings, ids) = poses::Bindings::new(rows, self.output_count)?;
        self.poses = Some(bindings);
        Ok(ids)
    }

    /// A snapshot for an explicit script read. Only this graph's handles are valid.
    pub fn read_pose(&self, id: u32) -> Option<[f64; 13]> {
        self.poses.as_ref()?.read(id)
    }
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
impl BehaviorGraph {
    #[cfg(target_arch = "wasm32")]
    #[wasm_bindgen(js_name = configurePoses)]
    pub fn web_configure_poses(&mut self, rows: &[f64]) -> Result<Vec<u32>, JsValue> {
        self.configure_poses(rows).map_err(JsValue::from_str)
    }

    #[cfg(target_arch = "wasm32")]
    #[wasm_bindgen(js_name = readPose)]
    pub fn web_read_pose(&self, id: u32) -> Result<Vec<f64>, JsValue> {
        self.read_pose(id)
            .map(|values| values.to_vec())
            .ok_or_else(|| JsValue::from_str("Invalid behavior pose handle"))
    }

    /// One bulk copy into reusable JS storage per observed graph revision.
    /// Kept as fallback when direct Wasm linear memory access is unavailable.
    #[cfg(target_arch = "wasm32")]
    #[wasm_bindgen(js_name = writePoseMatrices)]
    pub fn write_pose_matrices(
        &mut self,
        output: &web_sys::js_sys::Float64Array,
    ) -> Result<(), JsValue> {
        let poses = self
            .poses
            .as_mut()
            .ok_or_else(|| JsValue::from_str("Missing behavior poses"))?;
        poses.with_matrices(|matrices| {
            if output.length() as usize != matrices.len() {
                return Err(JsValue::from_str("Invalid behavior matrix storage"));
            }
            output.copy_from(matrices);
            Ok(())
        })
    }

    /// Expose the Wasm linear memory once so JS can read retained pose tables
    /// without copying, re-acquiring the ArrayBuffer whenever memory.grow runs.
    #[cfg(target_arch = "wasm32")]
    #[wasm_bindgen(js_name = poseMemory)]
    pub fn pose_memory(&self) -> JsValue {
        wasm_bindgen::memory()
    }

    /// Refresh only dirty local pose matrices and return the linear-memory byte
    /// offset of the contiguous `count * 16` f64 buffer.
    #[cfg(target_arch = "wasm32")]
    #[wasm_bindgen(js_name = poseMatricesPtr)]
    pub fn pose_matrices_ptr(&mut self) -> Result<u32, JsValue> {
        let poses = self
            .poses
            .as_mut()
            .ok_or_else(|| JsValue::from_str("Missing behavior poses"))?;
        Ok(poses.with_matrices(|matrices| matrices.as_ptr() as u32))
    }

    /// Linear-memory byte offset of the contiguous `count * 13` f64 pose values.
    #[cfg(target_arch = "wasm32")]
    #[wasm_bindgen(js_name = poseValuesPtr)]
    pub fn pose_values_ptr(&self) -> Result<u32, JsValue> {
        let poses = self
            .poses
            .as_ref()
            .ok_or_else(|| JsValue::from_str("Missing behavior poses"))?;
        Ok(poses.values_ptr() as u32)
    }

    /// v1 streams all changes. v2 adds a count of changes consumed in
    /// Rust and streams only residual (output index, value) pairs.
    pub fn update(&mut self, time: f64, inputs: &[f64]) -> Result<Vec<f64>, String> {
        let result = self.graph.update(time, inputs)?;
        if let Some(poses) = &mut self.poses {
            return Ok(poses.publish(result));
        }
        let mut packet = Vec::with_capacity(3 + 2 * result.changes.len());
        packet.extend([
            1.,
            result.evaluated_nodes as f64,
            result.changes.len() as f64,
        ]);
        for &(index, value) in result.changes {
            packet.extend([index as f64, value]);
        }
        Ok(packet)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn behavior_packet_rejects_bad_headers_indices_and_operands() {
        for code in [
            &[][..],
            &[2., 0., 1., 0., 0.],
            &[1., -1., 1., 0., 0.],
            &[1., 0.5, 1., 0., 0.],
            &[1., 1_000_001., 1., 0., 0.],
            &[1., 0., 1., 0.],
            &[1., 0., 1., 0., 0., 0.],
            &[1., 1., 2., 1., 0.],
            &[1., 0., 0., f64::NAN, 0.],
            &[1., 2., 2., 0.5, 0.],
            &[1., 0., 3., 0., 0.],
            &[1., 0., 1., 0., 1.],
            &[1., 0., 14., 0., 0.],
        ] {
            assert!(BehaviorGraph::new(code, &[0]).is_err());
        }
        let program = [1., 0., 1., 0., 0.];
        assert!(BehaviorGraph::new(&program, &[]).is_err());
        assert!(BehaviorGraph::new(&program, &[0, 1]).is_err());
        let mut graph = BehaviorGraph::new(&program, &[0, 0]).unwrap();
        assert_eq!(graph.update(2., &[]).unwrap(), [1., 1., 2., 0., 2., 1., 2.]);
        assert_eq!(graph.update(2., &[]).unwrap(), [1., 0., 0.]);
    }
}
