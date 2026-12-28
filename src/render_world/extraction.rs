//! Ordered draw and light candidates from a retained, depth-first hierarchy.
//! Visibility prunes descendants. Layer membership and material visibility
//! filter individual candidates later and never hide a whole subtree.

#[derive(Clone, Copy, Debug)]
pub struct SceneEntry {
    pub parent: Option<usize>,
    pub visible: bool,
    pub candidate: bool,
}

struct Node {
    end: usize,
    visible: bool,
    candidate: bool,
}

/// One list per scene. Rebuild it on structural edits. Visible flags can
/// change independently of transform updates, even under hidden parents.
#[derive(Default)]
pub struct SceneIndex {
    nodes: Vec<Node>,
    candidates: Vec<u32>,
    visited: usize,
}

impl SceneIndex {
    /// Parents are indices in depth-first preorder. Validate that each
    /// parent is still open before computing exclusive subtree endpoints.
    pub fn new(entries: impl IntoIterator<Item = SceneEntry>) -> Result<Self, &'static str> {
        let mut index = Self::default();
        let mut stack = Vec::<usize>::new();
        for e in entries {
            let i = index.nodes.len();
            if i > u32::MAX as usize {
                return Err("Too many scene entries");
            }
            while stack.last().copied() != e.parent {
                let top = stack.pop().ok_or("Expected depth-first scene order")?;
                index.nodes[top].end = i;
            }
            stack.push(i);
            index.nodes.push(Node {
                end: 0,
                visible: e.visible,
                candidate: e.candidate,
            });
        }
        for i in stack {
            index.nodes[i].end = index.nodes.len();
        }
        index.extract();
        Ok(index)
    }

    /// Apply edits atomically. Input order is significant for repeated slots.
    /// Reports whether the hierarchy had to be traversed again.
    pub fn update(&mut self, edits: &[(usize, bool)]) -> Result<bool, &'static str> {
        if edits.iter().any(|&(slot, _)| slot >= self.nodes.len()) {
            return Err("Unknown visibility slot");
        }
        let mut changed = false;
        for &(slot, visible) in edits {
            let node = &mut self.nodes[slot];
            changed |= node.visible != visible;
            node.visible = visible;
        }
        if changed {
            self.extract();
        }
        Ok(changed)
    }

    /// Visible render candidates in source order, before camera layers.
    pub fn candidates(&self) -> &[u32] {
        &self.candidates
    }

    /// Logical number of visible nodes including groups.
    pub fn visible_count(&self) -> usize {
        self.visited
    }

    fn extract(&mut self) {
        self.candidates.clear();
        self.visited = 0;
        let mut i = 0;
        while let Some(node) = self.nodes.get(i) {
            if !node.visible {
                i = node.end;
                continue;
            }
            self.visited += 1;
            if node.candidate {
                self.candidates.push(i as u32);
            }
            i += 1;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(parent: Option<usize>, visible: bool, candidate: bool) -> SceneEntry {
        SceneEntry {
            parent,
            visible,
            candidate,
        }
    }

    #[test]
    fn hidden_subtree_edits_survive_and_bad_rows_are_atomic() {
        let mut scene = SceneIndex::new([
            entry(None, true, false),
            entry(Some(0), false, true),
            entry(Some(1), true, true),
            entry(Some(0), true, true),
            entry(None, true, true),
        ])
        .unwrap();
        assert_eq!(scene.candidates(), &[3, 4]);
        assert_eq!(scene.visible_count(), 3);
        scene.update(&[(2, false)]).unwrap();
        scene.update(&[(1, true)]).unwrap();
        assert_eq!(scene.candidates(), &[1, 3, 4]);
        assert!(scene.update(&[(1, false), (5, true)]).is_err());
        assert!(!scene.update(&[(1, true)]).unwrap());
        scene.update(&[(2, true), (3, false)]).unwrap();
        assert_eq!(scene.candidates(), &[1, 2, 4]);
        scene.update(&[(0, false)]).unwrap();
        assert_eq!(scene.candidates(), &[4]);
        assert_eq!(scene.visible_count(), 1);
    }

    #[test]
    fn closed_parent_rejected_and_deep_tree_is_iterative() {
        let root = entry(None, true, false);
        assert!(SceneIndex::new([root, root, entry(Some(0), true, true)]).is_err());
        let mut chain =
            SceneIndex::new((0..100_000usize).map(|i| entry(i.checked_sub(1), true, i == 99_999)))
                .unwrap();
        assert_eq!(chain.candidates(), &[99_999]);
        chain.update(&[(0, false)]).unwrap();
        assert!(chain.candidates().is_empty());
        assert_eq!(chain.visible_count(), 0);
    }
}
