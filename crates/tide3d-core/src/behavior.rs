//! Retained scalar expressions for a single changing row of semantic inputs.
use crate::TransformOp;
use std::{cmp::Reverse, collections::BinaryHeap};

/// The changes from one successful [BehaviorGraph::update].
#[derive(Debug, PartialEq)]
pub struct BehaviorUpdate<'a> {
    /// Includes changed source nodes. A cache hit evaluates zero nodes.
    pub evaluated_nodes: usize,
    /// (output index, new value) in binding order. Includes every output on
    /// the first update, even when multiple outputs read the same expression.
    pub changes: &'a [(usize, f64)],
}

#[derive(Clone, Copy)]
enum Consumer {
    Node(usize),
    Output(usize),
}

/// Nodes are already in topological order. Keep one heap entry per nonempty
/// block and consume the lowest set bit first. A newly scheduled successor
/// can share the current block, but cannot precede the node that scheduled it.
/// Sparse graphs never walk the gaps between blocks.
struct Pending {
    blocks: BinaryHeap<Reverse<usize>>,
    bits: Vec<u64>,
}

impl Pending {
    fn new(len: usize) -> Self {
        Self {
            blocks: BinaryHeap::new(),
            bits: vec![0; len.div_ceil(64)],
        }
    }

    fn insert(&mut self, node: usize) {
        let block = node / 64;
        let word = &mut self.bits[block];
        if *word == 0 {
            self.blocks.push(Reverse(block));
        }
        *word |= 1 << (node % 64);
    }

    fn pop(&mut self) -> Option<usize> {
        let &Reverse(block) = self.blocks.peek()?;
        let word = &mut self.bits[block];
        let bit = word.trailing_zeros() as usize;
        *word &= *word - 1;
        if *word == 0 {
            self.blocks.pop();
        }
        Some(block * 64 + bit)
    }

    fn clear(&mut self) {
        for Reverse(block) in self.blocks.drain() {
            self.bits[block] = 0;
        }
    }
}

/// An immutable scalar program with cached results and reverse dependencies.
/// Each update reads all inputs, evaluates only invalidated expressions and
/// reports changed outputs. Drop this graph to release all associated state.
///
/// ```
/// use tide3d_core::{BehaviorGraph, TransformOp::*};
/// let mut graph = BehaviorGraph::new(
///     vec![Input(0), Time, Mul(0, 1), Input(1)], vec![2, 3], 2,
/// )?;
/// assert_eq!(graph.update(0.5, &[2., 4.])?.changes, &[(0, 1.), (1, 4.)]);
/// assert_eq!(graph.update(1.0, &[2., 4.])?.changes, &[(0, 2.)]);
/// assert_eq!(graph.output(1), Some(4.));
/// # Ok::<(), &'static str>(())
/// ```
pub struct BehaviorGraph {
    ops: Vec<TransformOp>,
    outputs: Vec<usize>,
    input_count: usize,
    sources: Vec<(usize, Option<usize>)>,
    consumers: Vec<Vec<Consumer>>,
    values: Vec<[f64; 1]>,
    initialized: bool,
    queue: Pending,
    undo: Vec<(usize, f64)>,
    changes: Vec<(usize, f64)>,
}

impl BehaviorGraph {
    /// Operands must refer to earlier nodes. Each output selects a node.
    pub fn new(
        ops: Vec<TransformOp>,
        outputs: Vec<usize>,
        input_count: usize,
    ) -> Result<Self, &'static str> {
        if outputs.is_empty() {
            return Err("Expected at least one behavior output");
        }
        let mut consumers = vec![Vec::new(); ops.len()];
        let width = TransformOp::validate(&ops, &outputs, |source, target| {
            consumers[source].push(Consumer::Node(target));
        })?;
        if width > input_count {
            return Err("Behavior input index out of bounds");
        }
        for (index, &node) in outputs.iter().enumerate() {
            consumers[node].push(Consumer::Output(index));
        }
        let sources = ops
            .iter()
            .enumerate()
            .filter_map(|(i, op)| match *op {
                TransformOp::Time => Some((i, None)),
                TransformOp::Input(c) => Some((i, Some(c))),
                _ => None,
            })
            .collect();
        Ok(Self {
            values: vec![[0.]; ops.len()],
            queue: Pending::new(ops.len()),
            ops,
            outputs,
            input_count,
            sources,
            consumers,
            initialized: false,
            undo: Vec::new(),
            changes: Vec::new(),
        })
    }

    /// Read an output from the last successful update.
    pub fn output(&self, index: usize) -> Option<f64> {
        if !self.initialized {
            return None;
        }
        self.outputs.get(index).map(|&i| self.values[i][0])
    }

    /// Evaluate at absolute time. Invalid or non-finite inputs and non-finite
    /// intermediate results leave the previous publication intact. Signed
    /// zeros compare by bits, as in JavaScript's Object.is.
    pub fn update(
        &mut self,
        time: f64,
        inputs: &[f64],
    ) -> Result<BehaviorUpdate<'_>, &'static str> {
        if inputs.len() != self.input_count
            || !time.is_finite()
            || !inputs.iter().all(|x| x.is_finite())
        {
            return Err("Expected finite behavior time and matching finite inputs");
        }
        self.changes.clear();
        if !self.initialized {
            // Nothing is published until the entire initial pass succeeds.
            for (i, &op) in self.ops.iter().enumerate() {
                let [value] = op.evaluate(&self.values, time, |c| [inputs[c]]);
                if !value.is_finite() {
                    return Err("Non-finite behavior result");
                }
                self.values[i] = [value];
            }
            self.initialized = true;
            self.changes.extend(
                self.outputs
                    .iter()
                    .enumerate()
                    .map(|(i, &node)| (i, self.values[node][0])),
            );
            return Ok(BehaviorUpdate {
                evaluated_nodes: self.ops.len(),
                changes: &self.changes,
            });
        }

        // Source nodes have no incoming edges. With strictly backward
        // references a min-heap visits all changed parents before a child,
        // even on reconverging paths of different lengths.
        for &(node, column) in &self.sources {
            let next = column.map_or(time, |c| inputs[c]);
            if next.to_bits() != self.values[node][0].to_bits() {
                self.queue.insert(node);
            }
        }
        let mut evaluated_nodes = 0;
        while let Some(i) = self.queue.pop() {
            evaluated_nodes += 1;
            let [value] = self.ops[i].evaluate(&self.values, time, |c| [inputs[c]]);
            if !value.is_finite() {
                for (node, previous) in self.undo.drain(..) {
                    self.values[node] = [previous];
                }
                self.queue.clear();
                return Err("Non-finite behavior result");
            }
            let [old] = self.values[i];
            if old.to_bits() == value.to_bits() {
                continue;
            }
            self.undo.push((i, old));
            self.values[i] = [value];
            for &target in &self.consumers[i] {
                match target {
                    Consumer::Node(j) => self.queue.insert(j),
                    Consumer::Output(index) => self.changes.push((index, value)),
                }
            }
        }
        self.undo.clear();
        self.changes.sort_unstable_by_key(|&(i, _)| i);
        Ok(BehaviorUpdate {
            evaluated_nodes,
            changes: &self.changes,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{TransformOp::*, TransformProgram};

    #[test]
    fn dirty_blocks_merge_fanout_and_clear_all_work_after_failure() {
        // Branches converge across 64-node boundaries. An early error must
        // leave neither pending bits nor partially evaluated values behind.
        let mut ops = vec![Time, Input(0), Sqrt(1)];
        let mut outputs = Vec::new();
        for _ in 0..256 {
            let k = ops.len();
            ops.extend([Add(0, 1), Add(k, 2)]);
            outputs.push(k + 1);
        }
        outputs.reverse();
        let mut graph = BehaviorGraph::new(ops, outputs, 1).unwrap();
        graph.update(0., &[1.]).unwrap();
        assert!(graph.update(1., &[-1.]).is_err());
        assert_eq!(graph.output(255), Some(2.));
        assert_eq!(graph.update(0., &[1.]).unwrap().evaluated_nodes, 0);
        let result = graph.update(1., &[4.]).unwrap();
        assert_eq!(result.evaluated_nodes, 515);
        assert_eq!(result.changes.len(), 256);
        assert!(result.changes.iter().copied().eq((0..256).map(|i| (i, 7.))));
        assert_eq!(graph.update(2., &[4.]).unwrap().evaluated_nodes, 513);
    }

    #[test]
    fn sparse_inputs_skip_idle_chains_and_unchanged_intermediates() {
        let mut ops = vec![Time, Input(0), Abs(1), Add(2, 2), Add(3, 1), Add(0, 4)];
        let mut outputs = vec![5, 1, 4, 5];
        for c in 1..=4096 {
            let i = ops.len();
            ops.extend([Input(c), Mul(i, i), Sin(i + 1)]);
            outputs.push(i + 2);
        }
        let mut graph = BehaviorGraph::new(ops, outputs, 4097).unwrap();
        let mut inputs = vec![2.; 4097];
        let first = graph.update(1., &inputs).unwrap();
        assert_eq!(first.evaluated_nodes, 6 + 4096 * 3);
        assert_eq!(first.changes.len(), 4100);
        assert_eq!(&first.changes[..4], &[(0, 7.), (1, 2.), (2, 6.), (3, 7.)]);

        assert_eq!(graph.update(1., &inputs).unwrap().evaluated_nodes, 0);
        inputs[4096] = 0.;
        let last = graph.update(1., &inputs).unwrap();
        assert_eq!(last.evaluated_nodes, 3);
        assert_eq!(last.changes, &[(4099, 0.)]);

        // abs is unchanged so the next add stays cached. The final node
        // depends on two changed parents but should only run once.
        inputs[0] = -2.;
        let next = graph.update(3., &inputs).unwrap();
        assert_eq!(next.evaluated_nodes, 5);
        assert_eq!(next.changes, &[(0, 5.), (1, -2.), (2, 2.), (3, 5.)]);
    }

    #[test]
    fn failed_updates_restore_sources_derived_values_and_pending_work() {
        let mut graph = BehaviorGraph::new(
            vec![Time, Input(0), Add(0, 1), Sqrt(1), Mul(2, 2), Add(3, 4)],
            vec![2, 3, 5],
            1,
        )
        .unwrap();
        assert!(graph.update(6., &[-1.]).is_err());
        assert_eq!(graph.output(0), None);
        let first = graph.update(1., &[4.]).unwrap();
        assert_eq!(first.changes, &[(0, 5.), (1, 2.), (2, 27.)]);
        for (time, inputs) in [
            (9., &[-1.][..]),
            (f64::MAX, &[4.][..]),
            (f64::NAN, &[1.][..]),
            (9., &[f64::INFINITY][..]),
            (9., &[][..]),
            (9., &[4., 5.][..]),
        ] {
            assert!(graph.update(time, inputs).is_err());
            assert_eq!(graph.output(0), Some(5.));
            assert_eq!(graph.output(1), Some(2.));
            assert_eq!(graph.output(2), Some(27.));
            let previous = graph.update(1., &[4.]).unwrap();
            assert_eq!(previous.evaluated_nodes, 0);
            assert!(previous.changes.is_empty());
        }
        assert!(graph.update(9., &[-1.]).is_err());
        let corrected = graph.update(9., &[9.]).unwrap();
        assert_eq!(corrected.changes, &[(0, 18.), (1, 3.), (2, 327.)]);
    }

    #[test]
    fn signed_zero_is_a_change_even_at_an_input_or_time_node() {
        let mut graph = BehaviorGraph::new(
            vec![Time, Input(0), Min(0, 1), Max(0, 1), Neg(2)],
            vec![0, 1, 2, 3, 4],
            1,
        )
        .unwrap();
        graph.update(0., &[0.]).unwrap();
        let delta = graph.update(-0., &[0.]).unwrap();
        let bits: Vec<_> = delta
            .changes
            .iter()
            .map(|&(i, x)| (i, x.is_sign_negative()))
            .collect();
        assert_eq!(bits, [(0, true), (2, true), (4, false)]);
        let delta = graph.update(-0., &[-0.]).unwrap();
        assert_eq!(delta.changes.len(), 2);
        assert!(delta.changes.iter().all(|&(_, x)| x.is_sign_negative()));
        assert_eq!(graph.output(5), None);
    }

    #[test]
    fn incremental_results_match_full_affine_program_across_rewinds() {
        let ops = vec![
            Input(0),
            Input(1),
            Time,
            Constant(1.),
            Add(0, 2),
            Sin(4),
            Cos(4),
            Neg(5),
            Mul(1, 1),
            Sqrt(8),
            Div(9, 3),
            Sub(1, 2),
            Min(0, 1),
            Max(0, 1),
        ];
        let outputs = [6, 7, 12, 11, 5, 6, 13, 10, 8, 4, 3, 2];
        let mut graph = BehaviorGraph::new(ops.clone(), outputs.to_vec(), 2).unwrap();
        let mut published = [f64::NAN; 12];
        let mut packed = Vec::new();
        for i in (0..100).chain((0..100).rev()) {
            let time = f64::from(i / 3) / 16.;
            let row = [f64::from(i % 5) - 2., f64::from(i / 7) - 8.];
            for &(index, value) in graph.update(time, &row).unwrap().changes {
                assert_ne!(published[index].to_bits(), value.to_bits());
                published[index] = value;
            }
            let mut full = TransformProgram::new(ops.clone(), outputs, 1, row.to_vec()).unwrap();
            full.write_instances(&mut packed, time, [255; 4], None)
                .unwrap();
            for (j, &value) in published.iter().enumerate() {
                assert_eq!(graph.output(j).unwrap().to_bits(), value.to_bits());
                let matrix_index = (j % 4) * 4 + j / 4;
                assert_eq!(
                    (value as f32).to_bits(),
                    packed[0].matrix[matrix_index].to_bits()
                );
            }
        }
    }
}
