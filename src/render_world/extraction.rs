//! Ordered draw and light candidates from a retained, depth-first hierarchy.
//! Visibility prunes descendants. Camera layers filter individual candidates
//! and never hide a whole subtree.

#[derive(Clone, Copy, Debug)]
pub struct SceneEntry {
    pub parent: Option<usize>,
    pub visible: bool,
    pub candidate: bool,
}

struct Node {
    end: usize,
    layers: u32,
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
        Self::with_layers(entries.into_iter().map(|e| (e, u32::MAX)))
    }

    /// Associate a 32-bit layer mask with each entry in preorder.
    pub fn with_layers(
        entries: impl IntoIterator<Item = (SceneEntry, u32)>,
    ) -> Result<Self, &'static str> {
        let mut index = Self::default();
        let mut stack = Vec::<usize>::new();
        for (e, layers) in entries {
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
                layers,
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
        self.update_with_layers(edits, &[])
    }

    /// Layer edits are [slot, mask]. They never require a hierarchy walk.
    /// Validate both lists before publishing either change.
    pub fn update_with_layers(
        &mut self,
        edits: &[(usize, bool)],
        layers: &[[u32; 2]],
    ) -> Result<bool, &'static str> {
        if layers
            .iter()
            .any(|&[slot, _]| slot as usize >= self.nodes.len())
        {
            return Err("Unknown layer slot");
        }
        if edits.iter().any(|&(slot, _)| slot >= self.nodes.len()) {
            return Err("Unknown visibility slot");
        }
        for &[slot, mask] in layers {
            self.nodes[slot as usize].layers = mask;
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

    /// Visible candidates in source order matching at least one camera layer.
    pub fn candidates_for(&self, mask: u32) -> impl Iterator<Item = u32> + '_ {
        self.candidates
            .iter()
            .copied()
            .filter(move |&slot| self.nodes[slot as usize].layers & mask != 0)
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
    fn camera_layers_filter_individual_nodes_and_survive_hidden_subtrees() {
        let high = 1 << 31;
        let mut scene = SceneIndex::with_layers([
            (entry(None, true, true), 0),
            (entry(Some(0), true, true), 1),
            (entry(Some(1), true, true), high),
            (entry(Some(0), true, true), 1 | high),
        ])
        .unwrap();
        assert_eq!(scene.visible_count(), 4);
        assert!(scene.candidates_for(high).eq([2, 3]));
        assert!(scene.candidates_for(1).eq([1, 3]));
        assert!(scene.candidates_for(0).next().is_none());
        assert!(scene.update_with_layers(&[(1, false)], &[[2, 1]]).unwrap());
        assert!(scene.candidates_for(1).eq([3]));
        assert!(
            scene
                .update_with_layers(&[(1, true)], &[[2, high], [4, 0]])
                .is_err()
        );
        assert!(scene.candidates_for(1).eq([3]));
        assert!(
            scene
                .update_with_layers(&[(9, true)], &[[2, high]])
                .is_err()
        );
        scene.update(&[(1, true)]).unwrap();
        assert!(scene.candidates_for(1).eq([1, 2, 3]));
        assert!(!scene.update_with_layers(&[], &[[2, high], [2, 0]]).unwrap());
        assert!(scene.candidates_for(u32::MAX).eq([1, 3]));
        assert_eq!(scene.candidates(), &[0, 1, 2, 3]);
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
