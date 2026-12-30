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
    /// None for double-sided geometry. Keep the side test enabled even
    /// when culled so the winding is current on re-entry.
    pub mirrored: Option<bool>,
}

impl FrameMember {
    fn selection(
        &self,
        matrix: &[f64; 16],
        camera: &Planes,
        shadow: Option<&Planes>,
    ) -> (bool, Option<bool>) {
        let selected = self.bounds.is_none_or(|sphere| {
            let caster = if self.casts_shadow { shadow } else { None };
            visible(camera, caster, sphere, matrix)
        });
        let mirrored = if selected && self.mirrored.is_some() {
            let a = matrix;
            let determinant = a[0] * (a[5] * a[10] - a[6] * a[9])
                - a[4] * (a[1] * a[10] - a[2] * a[9])
                + a[8] * (a[1] * a[6] - a[2] * a[5]);
            Some(determinant < 0.)
        } else {
            self.mirrored
        };
        (selected, mirrored)
    }

    pub fn matches(&self, matrix: &[f64; 16], camera: &Planes, shadow: Option<&Planes>) -> bool {
        self.selection(matrix, camera, shadow) == (self.selected, self.mirrored)
    }
}

/// Reclassify just these positions in the submitted membership list.
/// A selected member may have entered the view or changed winding.
#[derive(Debug, PartialEq)]
pub struct FrameChange {
    pub index: usize,
    pub selected: bool,
    pub mirrored: Option<bool>,
}

/// Advance the layout atomically. Missing identities and changes beyond the
/// caller's budget require full classification and leave the baseline intact.
pub fn update_frame(
    members: &mut [FrameMember],
    tree: &TransformTree,
    mut resolve: impl FnMut(u32) -> Option<usize>,
    camera: &Planes,
    shadow: Option<&Planes>,
    limit: usize,
) -> Option<Vec<FrameChange>> {
    let mut changes = Vec::new();
    for (index, m) in members.iter().enumerate() {
        let matrix = tree.world(resolve(m.id)?)?;
        let (selected, mirrored) = m.selection(matrix, camera, shadow);
        if (selected, mirrored) != (m.selected, m.mirrored) {
            if changes.len() == limit {
                return None;
            }
            changes.push(FrameChange {
                index,
                selected,
                mirrored,
            });
        }
    }
    for change in &changes {
        let member = &mut members[change.index];
        member.selected = change.selected;
        member.mirrored = change.mirrored;
    }
    Some(changes)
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

    #[test]
    fn sparse_selection_is_ordered_atomic_and_tracks_the_last_successful_frame() {
        let mut tree = TransformTree::default();
        let pose = |x, sx| Transform {
            translation: [x, 0., 0.],
            scale: [sx, 1., 1.],
            ..Default::default()
        };
        tree.update(
            4,
            &[
                (0, pose(-2., 1.)),
                (1, pose(-2., 1.)),
                (2, pose(1., -1.)),
                (3, pose(1., -1.)),
            ],
        )
        .unwrap();
        let mut members = [0, 1, 2, 3].map(|id| FrameMember {
            id,
            bounds: Some([0., 0., 0., 0.1]),
            casts_shadow: id == 1,
            selected: true,
            mirrored: (id != 3).then_some(false),
        });
        let mut camera = [[0.; 4]; 6];
        camera[0] = [1., 0., 0., 0.];
        let shadow = [[0.; 4]; 6];
        let resolve = |id: u32| Some(id as usize);
        assert!(update_frame(&mut members, &tree, resolve, &camera, Some(&shadow), 1).is_none());
        assert!(
            update_frame(
                &mut members,
                &tree,
                |id| (id != 3).then_some(id as usize),
                &camera,
                Some(&shadow),
                4
            )
            .is_none()
        );
        assert!(members[0].selected && members[2].mirrored == Some(false));
        let changes =
            update_frame(&mut members, &tree, resolve, &camera, Some(&shadow), 2).unwrap();
        assert_eq!(
            changes,
            [
                FrameChange {
                    index: 0,
                    selected: false,
                    mirrored: Some(false)
                },
                FrameChange {
                    index: 2,
                    selected: true,
                    mirrored: Some(true)
                },
            ]
        );
        tree.update(4, &[(0, pose(-2., -1.))]).unwrap();
        assert!(matches_frame(
            &members,
            &tree,
            resolve,
            &camera,
            Some(&shadow)
        ));
        let changes = update_frame(&mut members, &tree, resolve, &camera, None, 1).unwrap();
        assert_eq!(changes[0].index, 1);
        camera[0][3] = 3.;
        let changes = update_frame(&mut members, &tree, resolve, &camera, None, 2).unwrap();
        assert_eq!(changes.len(), 2);
        assert!(changes[0].selected && changes[0].mirrored == Some(true));
        assert!(changes[1].selected && changes[1].mirrored == Some(false));
        assert!(
            update_frame(&mut members, &tree, resolve, &camera, None, 0)
                .unwrap()
                .is_empty()
        );
    }
}
