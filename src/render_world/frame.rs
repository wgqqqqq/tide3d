//! Conditions under which a previously classified set of rigid draws is
//! still valid. Pose changes are allowed: only selection and face orientation
//! affect membership. The caller owns material, resource and topology edits.
use crate::{
    transform_tree::TransformTree,
    visibility::{Planes, visible},
};

#[derive(Clone, Copy)]
pub struct FrameMember {
    pub id: u32,
    pub bounds: Option<[f64; 4]>,
    pub casts_shadow: bool,
    pub selected: bool,
    /// None for double-sided or omitted geometry.
    pub mirrored: Option<bool>,
}

impl FrameMember {
    pub fn matches(&self, matrix: &[f64; 16], camera: &Planes, shadow: Option<&Planes>) -> bool {
        if let Some(sphere) = self.bounds {
            let caster = if self.casts_shadow { shadow } else { None };
            if visible(camera, caster, sphere, matrix) != self.selected {
                return false;
            }
        }
        if let Some(mirrored) = self.mirrored {
            let a = matrix;
            let determinant = a[0] * (a[5] * a[10] - a[6] * a[9])
                - a[4] * (a[1] * a[10] - a[2] * a[9])
                + a[8] * (a[1] * a[6] - a[2] * a[5]);
            if (determinant < 0.) != mirrored {
                return false;
            }
        }
        true
    }
}

/// Validate the whole layout before replay. Never reuse a missing identity
/// or rely on an unchanged camera when objects can move between frames.
pub fn matches_frame(
    members: &[FrameMember],
    tree: &TransformTree,
    mut resolve: impl FnMut(u32) -> Option<usize>,
    camera: &Planes,
    shadow: Option<&Planes>,
) -> bool {
    members.iter().all(|m| {
        resolve(m.id)
            .and_then(|slot| tree.world(slot))
            .is_some_and(|matrix| m.matches(matrix, camera, shadow))
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::transform_tree::Transform;

    #[test]
    fn moving_across_planes_and_reflecting_a_parent_invalidate_layout() {
        let mut tree = TransformTree::default();
        let member = FrameMember {
            id: 9,
            bounds: Some([0., 0., 0., 0.1]),
            casts_shadow: true,
            selected: true,
            mirrored: Some(false),
        };
        let mut camera = [[0.; 4]; 6];
        camera[0] = [1., 0., 0., 0.];
        let visible = |tree: &TransformTree, m: FrameMember, shadow| {
            matches_frame(&[m], tree, |id| (id == 9).then_some(1), &camera, shadow)
        };
        let pose = |x, s| Transform {
            translation: [x, 0., 0.],
            scale: [s, 1., 1.],
            ..Default::default()
        };
        tree.update(
            2,
            &[
                (0, pose(1., 1.)),
                (
                    1,
                    Transform {
                        parent: Some(0),
                        ..Default::default()
                    },
                ),
            ],
        )
        .unwrap();
        assert!(visible(&tree, member, None));
        tree.update(2, &[(0, pose(-2., 1.))]).unwrap();
        assert!(!visible(&tree, member, None));
        assert!(visible(&tree, member, Some(&[[0.; 4]; 6])));
        assert!(visible(
            &tree,
            FrameMember {
                selected: false,
                ..member
            },
            None
        ));
        tree.update(2, &[(0, pose(4., -1.))]).unwrap();
        assert!(!visible(&tree, member, None));
        assert!(visible(
            &tree,
            FrameMember {
                mirrored: None,
                ..member
            },
            None
        ));
        assert!(!visible(&tree, FrameMember { id: 10, ..member }, None));
    }
}
