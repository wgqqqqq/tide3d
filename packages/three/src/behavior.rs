//! Shared QuickJS and Wasm adapter. v1 program: [1, input count, (op, a, b)*].
//! A second array selects the result node of each output.
use crate::scalar;
#[cfg(target_arch = "wasm32")]
use wasm_bindgen::prelude::*;

const LIMIT: usize = 1_000_000;

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub struct BehaviorGraph(tide3d::BehaviorGraph);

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
        let outputs = outputs.iter().map(|&i| i as usize).collect();
        tide3d::BehaviorGraph::new(ops, outputs, input_count).map(Self)
    }
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
impl BehaviorGraph {
    /// [version, evaluated nodes, changed outputs, (output index, value)*].
    pub fn update(&mut self, time: f64, inputs: &[f64]) -> Result<Vec<f64>, String> {
        let result = self.0.update(time, inputs)?;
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
