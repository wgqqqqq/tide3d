//! Double-precision transforms for scene authors. Each update supplies a dense
//! parent-before-child node count and only the changed slots. Unlike SceneState,
//! these slots are transient traversal positions, not durable gameplay IDs.

/// Column-major, matching Object3D.matrix and Matrix4.elements.
pub type Matrix = [f64; 16];

/// One bit per column-major element. Applies only to the preceding
/// publication of the same slot, never to a newly bound consumer.
#[derive(Default, Debug, Clone, Copy, PartialEq, Eq)]
pub struct MatrixChanges {
    pub local: u16,
    pub world: u16,
}

fn changed_elements(old: &Matrix, new: &Matrix) -> u16 {
    let mut mask = 0;
    for i in 0..16 {
        if old[i].to_bits() != new[i].to_bits() {
            mask |= 1 << i;
        }
    }
    mask
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Transform {
    pub parent: Option<usize>,
    pub translation: [f64; 3],
    /// XYZW, used as-is to match Matrix4.compose.
    pub quaternion: [f64; 4],
    pub scale: [f64; 3],
}

impl Default for Transform {
    fn default() -> Self {
        Self {
            parent: None,
            translation: [0.; 3],
            quaternion: [0., 0., 0., 1.],
            scale: [1.; 3],
        }
    }
}

impl Transform {
    /// Compose the local column-major matrix without a scene or parent lookup.
    pub fn local(self) -> Matrix {
        let [x, y, z, w] = self.quaternion;
        let [sx, sy, sz] = self.scale;
        let [tx, ty, tz] = self.translation;
        let (dx, dy, dz) = (x + x, y + y, z + z);
        let (xx, xy, xz) = (x * dx, x * dy, x * dz);
        let (yy, yz, zz) = (y * dy, y * dz, z * dz);
        let (wx, wy, wz) = (w * dx, w * dy, w * dz);
        [
            (1. - (yy + zz)) * sx,
            (xy + wz) * sx,
            (xz - wy) * sx,
            0.,
            (xy - wz) * sy,
            (1. - (xx + zz)) * sy,
            (yz + wx) * sy,
            0.,
            (xz + wy) * sz,
            (yz - wx) * sz,
            (1. - (xx + yy)) * sz,
            0.,
            tx,
            ty,
            tz,
            1.,
        ]
    }
}

/// Compose a GPU palette row with the same order and precision as Matrix4.
/// Round once, after the entire bind-space transformation.
pub fn skin_matrix(
    inverse_bind: &Matrix,
    bone_world: &Matrix,
    bone_inverse: &Matrix,
    bind: &Matrix,
) -> [f32; 16] {
    let local = product(inverse_bind, bone_world);
    let rest = product(&local, bone_inverse);
    product(&rest, bind).map(|v| v as f32)
}

/// Multiply column-major matrices without rounding intermediate terms.
/// Shared by scene transforms, view preparation and the shader bridge.
pub fn product(a: &Matrix, b: &Matrix) -> Matrix {
    // Do not reassociate these operations. JS reads back the same precision.
    std::array::from_fn(|i| {
        let row = i % 4;
        let col = i - row;
        a[row] * b[col]
            + a[row + 4] * b[col + 1]
            + a[row + 8] * b[col + 2]
            + a[row + 12] * b[col + 3]
    })
}

#[derive(Default)]
struct Node {
    parent: Option<usize>,
    local: Matrix,
    world: Matrix,
    dirty: bool,
    changes: MatrixChanges,
    child: Option<usize>,
    sibling: Option<usize>,
}

/// An independent CPU scene forest. Parent changes propagate through unchanged
/// descendants during the same update. Shrinking the count drops trailing nodes.
#[derive(Default)]
pub struct TransformTree {
    nodes: Vec<Node>,
    changed: Vec<usize>,
    pending: Vec<usize>,
    visited: usize,
}

impl TransformTree {
    /// Apply edits in strictly ascending slot order. New slots require an edit.
    /// A rejected input does not change the previous tree or dirty list.
    pub fn update(
        &mut self,
        count: usize,
        edits: &[(usize, Transform)],
    ) -> Result<(), &'static str> {
        self.apply::<false>(count, edits)
    }

    /// Like `update`, but compare the previous matrices in place before
    /// overwriting them. Useful when publishing to a retained external array.
    /// New slots report all bits set, even for zero-valued elements.
    pub fn update_with_changes(
        &mut self,
        count: usize,
        edits: &[(usize, Transform)],
    ) -> Result<(), &'static str> {
        self.apply::<true>(count, edits)
    }

    fn apply<const TRACK: bool>(
        &mut self,
        count: usize,
        edits: &[(usize, Transform)],
    ) -> Result<(), &'static str> {
        let mut next = self.nodes.len().min(count);
        let mut previous = None;
        for &(index, pose) in edits {
            if index >= count || previous.is_some_and(|p| index <= p) || index > next {
                return Err("Expected ordered, complete transform slots");
            }
            if pose.parent.is_some_and(|p| p >= index) {
                return Err("Expected a preceding parent slot");
            }
            if !pose
                .translation
                .iter()
                .chain(&pose.quaternion)
                .chain(&pose.scale)
                .all(|v| v.is_finite())
            {
                return Err("Non-finite transform");
            }
            previous = Some(index);
            if next == index {
                next += 1;
            }
        }
        if next != count {
            return Err("Missing new transform slots");
        }
        for i in self.changed.drain(..) {
            self.nodes[i].dirty = false;
            self.nodes[i].changes = MatrixChanges::default();
        }
        let old_count = self.nodes.len();
        let mut rebuild = count != old_count;
        self.nodes.resize_with(count, Node::default);
        for &(i, pose) in edits {
            let node = &mut self.nodes[i];
            let local = pose.local();
            node.changes.local = if TRACK && i < old_count {
                changed_elements(&node.local, &local)
            } else {
                u16::MAX
            };
            node.local = local;
            rebuild |= node.parent != pose.parent;
            node.parent = pose.parent;
        }
        // Sibling links work with either breadth-first or depth-first input.
        // A changed parent or slot count is the only reason to rebuild them.
        if rebuild {
            for node in &mut self.nodes {
                node.child = None;
            }
            for i in (0..count).rev() {
                if let Some(p) = self.nodes[i].parent {
                    self.nodes[i].sibling = self.nodes[p].child.replace(i);
                }
            }
        }
        for &(slot, _) in edits {
            if self.nodes[slot].dirty {
                continue;
            }
            self.pending.push(slot);
            while let Some(i) = self.pending.pop() {
                let (ancestors, rest) = self.nodes.split_at_mut(i);
                let node = &mut rest[0];
                node.dirty = true;
                let world = node
                    .parent
                    .map_or(node.local, |p| product(&ancestors[p].world, &node.local));
                node.changes.world = if TRACK && i < old_count {
                    changed_elements(&node.world, &world)
                } else {
                    u16::MAX
                };
                node.world = world;
                self.changed.push(i);
                let mut cursor = node.child;
                let base = self.pending.len();
                while let Some(child) = cursor {
                    self.pending.push(child);
                    cursor = self.nodes[child].sibling;
                }
                self.pending[base..].reverse();
            }
        }
        // Preserve the ascending delta packet contract for interleaved forests.
        if !self.changed.is_sorted() {
            self.changed.sort_unstable();
        }
        self.visited = if rebuild { count } else { self.changed.len() };
        Ok(())
    }

    /// Slots inspected for topology rebuild or transform propagation, excluding
    /// validation of the caller's edit list and any host-side source scan.
    pub fn visited(&self) -> usize {
        self.visited
    }

    /// All slots recomputed by the last successful update, including descendants.
    pub fn changed(&self) -> &[usize] {
        &self.changed
    }

    /// Changes from the last successful update. Untracked updates mark
    /// every element of a recomputed matrix as potentially changed.
    pub fn matrix_changes(&self, index: usize) -> Option<MatrixChanges> {
        self.nodes.get(index).map(|n| n.changes)
    }

    pub fn local(&self, index: usize) -> Option<&Matrix> {
        self.nodes.get(index).map(|n| &n.local)
    }

    pub fn world(&self, index: usize) -> Option<&Matrix> {
        self.nodes.get(index).map(|n| &n.world)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scalar_masks_follow_publication_order_and_propagated_world_changes() {
        let mut tree = TransformTree::default();
        let mut parent = Transform::default();
        let mut child = Transform {
            parent: Some(0),
            translation: [4., 0., 0.],
            ..Default::default()
        };
        tree.update_with_changes(2, &[(0, parent), (1, child)])
            .unwrap();
        let all = MatrixChanges {
            local: u16::MAX,
            world: u16::MAX,
        };
        assert_eq!(tree.matrix_changes(1), Some(all));
        parent.translation[0] = 2.;
        tree.update_with_changes(2, &[(0, parent)]).unwrap();
        let x = 1 << 12;
        assert_eq!(
            tree.matrix_changes(0),
            Some(MatrixChanges { local: x, world: x })
        );
        assert_eq!(
            tree.matrix_changes(1),
            Some(MatrixChanges { local: 0, world: x })
        );
        // An opposite local edit cancels parent motion in the child world.
        parent.translation[0] = 3.;
        child.translation[0] = 3.;
        tree.update_with_changes(2, &[(0, parent), (1, child)])
            .unwrap();
        assert_eq!(
            tree.matrix_changes(1),
            Some(MatrixChanges { local: x, world: 0 })
        );
        assert!(tree.update_with_changes(3, &[]).is_err());
        assert_eq!(tree.matrix_changes(1).unwrap().local, x);
        parent.translation[2] = -0.;
        tree.update_with_changes(2, &[(0, parent)]).unwrap();
        assert_eq!(tree.matrix_changes(0).unwrap().local, 1 << 14);
        tree.update(1, &[(0, parent)]).unwrap();
        assert_eq!(tree.matrix_changes(0), Some(all));
        assert_eq!(tree.matrix_changes(1), None);
        tree.update_with_changes(2, &[(1, child)]).unwrap();
        assert_eq!(tree.matrix_changes(0), Some(MatrixChanges::default()));
        assert_eq!(tree.matrix_changes(1), Some(all));
    }

    #[test]
    fn sparse_parent_change_preserves_unrelated_roots() {
        let mut tree = TransformTree::default();
        let parent = Transform {
            scale: [-2., 3., 4.],
            quaternion: [0., 0., 1., 0.],
            ..Default::default()
        };
        let child = Transform {
            translation: [1., 2., 3.],
            parent: Some(0),
            ..Default::default()
        };
        tree.update(3, &[(0, parent), (1, child), (2, Transform::default())])
            .unwrap();
        assert_eq!(&tree.world(1).unwrap()[12..15], &[2., -6., 12.]);
        tree.update(3, &[]).unwrap();
        assert!(tree.changed().is_empty());
        tree.update(
            3,
            &[(
                0,
                Transform {
                    translation: [3., 1., -1.],
                    ..parent
                },
            )],
        )
        .unwrap();
        assert_eq!(tree.changed(), &[0, 1]);
        assert_eq!(&tree.world(1).unwrap()[12..15], &[5., -5., 11.]);
        tree.update(
            2,
            &[(
                1,
                Transform {
                    parent: None,
                    ..child
                },
            )],
        )
        .unwrap();
        assert_eq!(tree.world(1), tree.local(1));
        assert!(tree.world(2).is_none());
    }

    #[test]
    fn sparse_branches_keep_order_across_shrink_reparent_and_overlap() {
        let mut tree = TransformTree::default();
        let node = |parent, x| Transform {
            parent,
            translation: [x, 0., 0.],
            ..Default::default()
        };
        let mut edits = vec![(0, node(None, 1.)), (1, node(None, 2.))];
        for i in 2..1024 {
            edits.push((i, node(Some(i % 2), i as f64)));
        }
        tree.update(1024, &edits).unwrap();
        tree.update(1024, &[(3, node(Some(1), 7.))]).unwrap();
        assert_eq!(tree.visited(), 1);
        assert_eq!(tree.world(3).unwrap()[12], 9.);
        tree.update(1024, &[(1, node(None, 3.)), (3, node(Some(1), 8.))])
            .unwrap();
        assert_eq!(tree.visited(), 512);
        assert_eq!(tree.changed().len(), 512);
        assert_eq!(tree.world(3).unwrap()[12], 11.);
        tree.update(4, &[(3, node(Some(2), 1.))]).unwrap();
        assert_eq!(tree.visited(), 4);
        tree.update(4, &[(0, node(None, 4.))]).unwrap();
        assert_eq!(tree.changed(), &[0, 2, 3]);
        assert_eq!(tree.world(3).unwrap()[12], 7.);
        tree.update(4, &[]).unwrap();
        assert_eq!(tree.visited(), 0);
    }

    #[test]
    fn rejects_invalid_batches_atomically() {
        let mut tree = TransformTree::default();
        let pose = Transform::default();
        tree.update(1, &[(0, pose)]).unwrap();
        assert!(
            tree.update(
                2,
                &[
                    (0, pose),
                    (
                        1,
                        Transform {
                            parent: Some(1),
                            ..pose
                        }
                    )
                ]
            )
            .is_err()
        );
        assert!(tree.update(2, &[]).is_err());
        assert!(tree.update(1, &[(0, pose), (0, pose)]).is_err());
        assert!(tree.update(usize::MAX, &[]).is_err());
        assert!(
            tree.update(
                1,
                &[(
                    0,
                    Transform {
                        scale: [f64::NAN; 3],
                        ..pose
                    }
                )]
            )
            .is_err()
        );
        assert_eq!(tree.changed(), &[0]);
        assert!(tree.world(1).is_none());
    }
}
