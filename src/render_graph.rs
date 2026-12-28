//! Small resource dependency graph for host-recorded passes.
//!
//! Build once per layout, then reuse the ordered passes on every frame.
//! Each logical resource has one producer. Use a new name for a new version.
//! The host retains all physical allocations and controls submission.
//!
//! ```
//! use tide3d::render_graph::RenderGraph;
//! let mut graph = RenderGraph::default();
//! graph.pass("shade", ["poses", "visible"], "color");
//! graph.pass("animate", [], "poses");
//! graph.pass("cull", [], "visible");
//! let passes = graph.compile("color", &["visible"]).unwrap();
//! assert_eq!(passes, ["animate", "shade"]);
//! ```
#[derive(Debug, PartialEq, Eq)]
pub enum GraphError<R> {
    Missing(R),
    MultipleWriters(R),
    Cycle(R),
}

struct Pass<P, R> {
    id: P,
    inputs: Vec<R>,
    output: R,
}

/// A pass produces one logical output, which may represent a bundle of buffers.
pub struct RenderGraph<P, R> {
    passes: Vec<Pass<P, R>>,
}

impl<P, R> Default for RenderGraph<P, R> {
    fn default() -> Self {
        Self { passes: vec![] }
    }
}

impl<P: Copy, R: Copy + Eq> RenderGraph<P, R> {
    pub fn pass(&mut self, id: P, inputs: impl IntoIterator<Item = R>, output: R) {
        self.passes.push(Pass {
            id,
            inputs: inputs.into_iter().collect(),
            output,
        });
    }

    /// Schedule reachable producers once, preserving input order. Imported
    /// resources, including valid caches, cut off their entire producer chain.
    pub fn compile(&self, target: R, imported: &[R]) -> Result<Vec<P>, GraphError<R>> {
        let mut state = vec![0u8; self.passes.len()];
        let mut order = Vec::with_capacity(self.passes.len());
        let mut pending = vec![(target, false)];
        while let Some((key, done)) = pending.pop() {
            if imported.contains(&key) {
                continue;
            }
            let mut writers = self
                .passes
                .iter()
                .enumerate()
                .filter(|(_, p)| p.output == key);
            let (i, p) = writers.next().ok_or(GraphError::Missing(key))?;
            if writers.next().is_some() {
                return Err(GraphError::MultipleWriters(key));
            }
            if done {
                order.push(p.id);
                state[i] = 2;
            } else if state[i] == 1 {
                return Err(GraphError::Cycle(key));
            } else if state[i] == 0 {
                state[i] = 1;
                pending.push((key, true));
                pending.extend(p.inputs.iter().rev().map(|&r| (r, false)));
            }
        }
        Ok(order)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn orders_shared_producers_and_prunes_disconnected_or_cached_inputs() {
        let mut g = RenderGraph::default();
        g.pass("color", [2, 3], 4);
        g.pass("normals", [1], 3);
        g.pass("depth", [1], 2);
        g.pass("skin", [0], 1);
        g.pass("unused", [8], 9);
        assert_eq!(
            g.compile(4, &[0]).unwrap(),
            ["skin", "depth", "normals", "color"]
        );
        assert_eq!(g.compile(4, &[1, 2]).unwrap(), ["normals", "color"]);
        assert_eq!(g.compile(4, &[]), Err(GraphError::Missing(0)));
        g.pass("cycle", [4], 0);
        assert_eq!(g.compile(4, &[]), Err(GraphError::Cycle(4)));
        g.pass("duplicate", [], 2);
        assert_eq!(g.compile(4, &[0]), Err(GraphError::MultipleWriters(2)));
    }
}
