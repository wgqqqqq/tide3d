//! Double-precision transforms for scene authors. Each update supplies a dense
//! parent-before-child node count and only the changed slots. Unlike SceneState,
//! these slots are transient traversal positions, not durable gameplay IDs.

/// Column-major, matching Object3D.matrix and Matrix4.elements.
pub type Matrix = [f64; 16];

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
    fn local(self) -> Matrix {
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

fn product(a: &Matrix, b: &Matrix) -> Matrix {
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
}

/// An independent CPU scene forest. Parent changes propagate through unchanged
/// descendants during the same update. Shrinking the count drops trailing nodes.
#[derive(Default)]
pub struct TransformTree {
    nodes: Vec<Node>,
    changed: Vec<usize>,
}

impl TransformTree {
    /// Apply edits in strictly ascending slot order. New slots require an edit.
    /// A rejected input does not change the previous tree or dirty list.
    pub fn update(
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
        self.changed.clear();
        self.nodes.resize_with(count, Node::default);
        if edits.is_empty() {
            return Ok(());
        }
        let mut pending = edits.iter().peekable();
        for i in 0..count {
            let (ancestors, rest) = self.nodes.split_at_mut(i);
            let node = &mut rest[0];
            node.dirty = pending.peek().is_some_and(|(slot, _)| *slot == i);
            if node.dirty {
                let pose = pending.next().unwrap().1;
                node.local = pose.local();
                node.parent = pose.parent;
            }
            let parent = node.parent.map(|p| &ancestors[p]);
            node.dirty |= parent.is_some_and(|p| p.dirty);
            if node.dirty {
                node.world = parent.map_or(node.local, |p| product(&p.world, &node.local));
                self.changed.push(i);
            }
        }
        Ok(())
    }

    /// All slots recomputed by the last successful update, including descendants.
    pub fn changed(&self) -> &[usize] {
        &self.changed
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
