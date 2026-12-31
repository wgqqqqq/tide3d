//! Conditions under which a previously classified set of rigid draws is
//! still valid. Pose changes are allowed: only selection and face orientation
//! affect membership. The caller owns material, resource and topology edits.
use super::RenderWorld;
use crate::{
    transform_tree::TransformTree,
    visibility::{Planes, intersects, visible, world_sphere},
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

fn mirrored(a: &[f64; 16]) -> bool {
    let determinant = a[0] * (a[5] * a[10] - a[6] * a[9]) - a[4] * (a[1] * a[10] - a[2] * a[9])
        + a[8] * (a[1] * a[6] - a[2] * a[5]);
    determinant < 0.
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
            Some(mirrored(matrix))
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
    update_indices(members, limit, 0..members.len(), |_, m| {
        Some(m.selection(tree.world(resolve(m.id)?)?, camera, shadow))
    })
}

// Only commit changes after every candidate passed identity and budget checks.
fn update_indices(
    members: &mut [FrameMember],
    limit: usize,
    indices: impl Iterator<Item = usize>,
    mut classify: impl FnMut(usize, &FrameMember) -> Option<(bool, Option<bool>)>,
) -> Option<Vec<FrameChange>> {
    let mut changes = Vec::new();
    for index in indices {
        let m = members.get(index)?;
        let (selected, mirrored) = classify(index, m)?;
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

/// Work performed by the latest view update, including a rejected attempt.
#[derive(Default, Debug, Clone, Copy, PartialEq, Eq)]
pub struct FrameChecks {
    pub transformed: usize,
    pub tested: usize,
    pub winding: usize,
}

const END: usize = usize::MAX;

/// A persistent, slot-bound view of one published transform tree. Pass the
/// complete planes whenever the layout, slot mapping or either frustum changes.
/// Empty planes reuse the last successful view and its membership order.
#[derive(Default)]
pub struct FrameIndex {
    views: Vec<Planes>,
    // Flat intrusive slot-to-member index for O(1) sparse change expansion.
    heads: Vec<usize>,
    next: Vec<usize>,
    spheres: Vec<[f64; 4]>,
    checks: FrameChecks,
    dirty: Vec<usize>,
    publication: Option<u64>,
}

impl FrameIndex {
    pub fn reset(&mut self) {
        self.views.clear();
        self.heads.clear();
        self.next.clear();
        self.spheres.clear();
        self.checks = FrameChecks::default();
        self.publication = None;
    }

    pub fn checks(&self) -> FrameChecks {
        self.checks
    }

    /// Members must already be resolved to local slots, including duplicate
    /// uses of a slot. Full planes can accompany new local bounds or face
    /// rules, so replace the previous classification on such calls.
    pub fn update(
        &mut self,
        members: &mut [FrameMember],
        world: &RenderWorld,
        tree: &TransformTree,
        views: &[Planes],
        limit: usize,
    ) -> Option<Vec<FrameChange>> {
        if !views.is_empty() {
            self.reset();
        }
        self.update_bound(members, world, tree, views, limit)
    }

    /// Update a stable layout. Reset before replacing any member, including
    /// its local bounds or face rule. Only the frusta may change without a
    /// reset. A missed publication or failed attempt forces a full rebuild.
    pub fn update_bound(
        &mut self,
        members: &mut [FrameMember],
        world: &RenderWorld,
        tree: &TransformTree,
        views: &[Planes],
        limit: usize,
    ) -> Option<Vec<FrameChange>> {
        if self.next.len() != members.len() {
            self.reset();
        }
        self.checks = FrameChecks::default();
        let previous = self.publication.take();
        if views.len() > 2 || (views.is_empty() && previous.is_none()) {
            return None;
        }
        let reuse = views.is_empty();
        if !reuse {
            self.views.clear();
            self.views.extend_from_slice(views);
        }
        let camera = self.views.first()?;
        let shadow = self.views.get(1);
        let consecutive = previous.and_then(|n| n.checked_add(1)) == Some(world.publication);
        let same = previous == Some(world.publication);
        if reuse && same {
            self.publication = previous;
            return Some(Vec::new());
        }
        self.spheres.resize(members.len(), [0.; 4]);
        let classify = |index: usize, member: &FrameMember| {
            let slot = member.id as usize;
            let mask = if same {
                0
            } else if consecutive {
                tree.matrix_changes(slot)?.world
            } else {
                u16::MAX
            };
            if reuse && mask == 0 {
                return Some((member.selected, member.mirrored));
            }
            let matrix = tree.world(slot)?;
            let selected = member.bounds.is_none_or(|local| {
                // The camera and shadow frusta may move independently of
                // the object. Only the latter invalidates its world bound.
                if mask != 0 {
                    self.spheres[index] = world_sphere(local, matrix);
                    self.checks.transformed += 1;
                }
                let caster = if member.casts_shadow { shadow } else { None };
                self.checks.tested += 1;
                intersects(camera, caster, self.spheres[index])
            });
            // A translation cannot change the determinant. A hidden mesh
            // could have flipped since it was last drawn, so check on entry.
            let winding = if selected
                && member.mirrored.is_some()
                && (!member.selected || mask & 0x0777 != 0)
            {
                self.checks.winding += 1;
                Some(mirrored(matrix))
            } else {
                member.mirrored
            };
            Some((selected, winding))
        };
        let sparse_limit = members.len() / 2;
        let mut use_sparse = false;
        if reuse && consecutive && !self.next.is_empty() {
            self.dirty.clear();
            let mut overflow = false;
            'slots: for &slot in tree.changed() {
                let mut cursor = self.heads.get(slot).copied().unwrap_or(END);
                while cursor != END {
                    self.dirty.push(cursor);
                    if self.dirty.len() > sparse_limit {
                        overflow = true;
                        break 'slots;
                    }
                    cursor = self.next[cursor];
                }
            }
            if overflow {
                self.dirty.clear();
            } else {
                if !self.dirty.is_sorted() {
                    self.dirty.sort_unstable();
                }
                use_sparse = true;
            }
        }
        let changes = if use_sparse {
            update_indices(members, limit, self.dirty.iter().copied(), classify)?
        } else {
            update_indices(members, limit, 0..members.len(), classify)?
        };
        if self.next.is_empty() && !members.is_empty() {
            self.next.resize(members.len(), END);
            for (i, m) in members.iter().enumerate().rev() {
                let slot = m.id as usize;
                if slot >= self.heads.len() {
                    self.heads.resize(slot + 1, END);
                }
                self.next[i] = std::mem::replace(&mut self.heads[slot], i);
            }
        }
        self.publication = Some(world.publication);
        Some(changes)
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
    use crate::render_world::DrawPlan;
    use crate::transform_tree::Transform;

    #[test]
    fn full_view_refreshes_changed_local_bounds_even_in_the_same_publication() {
        let mut tree = TransformTree::default();
        tree.update(1, &[(0, Transform::default())]).unwrap();
        let mut world = RenderWorld::default();
        world.publish(&tree);
        let mut index = FrameIndex::default();
        let mut members = [FrameMember {
            id: 0,
            bounds: Some([0., 0., 0., 0.1]),
            casts_shadow: false,
            selected: true,
            mirrored: None,
        }];
        let mut camera = [[0.; 4]; 6];
        camera[0] = [-1., 0., 0., 1.];
        index
            .update(&mut members, &world, &tree, &[camera], 1)
            .unwrap();
        members[0].bounds = Some([10., 0., 0., 0.1]);
        index
            .update(&mut members, &world, &tree, &[camera], 1)
            .unwrap();
        assert!(!members[0].selected);
        tree.update_with_changes(1, &[]).unwrap();
        world.publish(&tree);
        members[0].bounds = None;
        index
            .update(&mut members, &world, &tree, &[camera], 1)
            .unwrap();
        assert!(members[0].selected);
    }

    #[test]
    fn retained_bounds_winding_and_draws_follow_world_space_changes() {
        let mut tree = TransformTree::default();
        let mut world = RenderWorld::default();
        let mut index = FrameIndex::default();
        let mut draws = DrawPlan::default();
        let mut members: [_; 64] = std::array::from_fn(|i| FrameMember {
            id: i as u32 + 1,
            bounds: Some([0., 0., 0., 0.1]),
            casts_shadow: i == 0,
            selected: true,
            mirrored: Some(false),
        });
        let mut reference = members;
        let resolve = |id| Some(id as usize);
        let pose = |x, sx| Transform {
            parent: Some(0),
            translation: [x, 0., 0.],
            scale: [sx, 1., 1.],
            ..Default::default()
        };
        let mut poses = vec![(0, Transform::default())];
        poses.extend((1..=64).map(|i| (i, pose(i as f64, 1.))));
        tree.update(65, &poses).unwrap();
        world.publish(&tree);
        draws.resize(1);
        draws.replace(0, 1..=64);
        draws.update(&world, &tree, 0, resolve).unwrap();
        assert_eq!(draws.edits(0).len(), 64);
        let mut camera = [[0.; 4]; 6];
        camera[0] = [1., 0., 0., 0.];
        let shadow = [[0.; 4]; 6];
        let mut check =
            |tree: &TransformTree, world: &RenderWorld, camera, send, shadow: Option<Planes>| {
                let expected =
                    update_frame(&mut reference, tree, resolve, &camera, shadow.as_ref(), 64);
                let views = [camera, shadow.unwrap_or(camera)];
                let count = if send {
                    1 + usize::from(shadow.is_some())
                } else {
                    0
                };
                assert_eq!(
                    index.update_bound(&mut members, world, tree, &views[..count], 64),
                    expected
                );
                index.checks()
            };
        assert_eq!(
            check(&tree, &world, camera, true, None),
            FrameChecks {
                transformed: 64,
                tested: 64,
                winding: 64
            }
        );
        // Moving the camera still tests every sphere. A caster outside the
        // camera stays visible through the independent shadow frustum.
        camera[0][3] = -2.5;
        assert_eq!(
            check(&tree, &world, camera, true, Some(shadow)),
            FrameChecks {
                transformed: 0,
                tested: 64,
                winding: 0
            }
        );
        tree.update_with_changes(65, &[(2, pose(2., -1.)), (3, pose(3.5, 1.))])
            .unwrap();
        world.publish(&tree);
        assert_eq!(
            check(&tree, &world, camera, false, Some(shadow)),
            FrameChecks {
                transformed: 2,
                tested: 2,
                winding: 0
            }
        );
        draws.update(&world, &tree, 0, resolve).unwrap();
        assert_eq!(draws.edits(0).len(), 2);
        // The reflected member was hidden at the time of the edit.
        camera[0][3] = 0.;
        assert_eq!(
            check(&tree, &world, camera, true, None),
            FrameChecks {
                transformed: 0,
                tested: 64,
                winding: 1
            }
        );
        // Rebase all 64 children against a translated parent, leaving the
        // world matrices and the original instance buffer exactly intact.
        poses[0].1.translation[0] = 1.;
        poses[2].1.scale[0] = -1.;
        poses[3].1.translation[0] = 3.5;
        for (_, child) in &mut poses[1..] {
            child.translation[0] -= 1.;
        }
        tree.update_with_changes(65, &poses).unwrap();
        world.publish(&tree);
        assert_eq!(tree.changed().len(), 65);
        assert_eq!(
            check(&tree, &world, camera, false, None),
            FrameChecks::default()
        );
        draws.update(&world, &tree, 0, resolve).unwrap();
        assert!(draws.changed_draws().is_empty());
        // A missed publication cannot use the later empty mask.
        tree.update_with_changes(65, &[(3, pose(-8., -1.))])
            .unwrap();
        world.publish(&tree);
        tree.update_with_changes(65, &[]).unwrap();
        world.publish(&tree);
        assert_eq!(
            check(&tree, &world, camera, false, None),
            FrameChecks {
                transformed: 64,
                tested: 64,
                winding: 63
            }
        );
        draws.update(&world, &tree, 0, resolve).unwrap();
        assert_eq!(draws.edits(0).len(), 1);
        assert_eq!(draws.edits(0)[0].1[12], -7.);
    }

    #[test]
    fn indexed_view_recovers_skipped_publications_and_orders_duplicate_slots() {
        let mut world = RenderWorld::default();
        let mut tree = TransformTree::default();
        let mut index = FrameIndex::default();
        let mut members = [4, 2, 1, 4, 3, 0, 5, 6].map(|id| FrameMember {
            id,
            bounds: Some([0., 0., 0., 0.1]),
            casts_shadow: false,
            selected: true,
            mirrored: Some(false),
        });
        let mut camera = [[0.; 4]; 6];
        camera[0][0] = 1.;
        let pose = |x| Transform {
            translation: [x, 0., 0.],
            ..Default::default()
        };
        tree.update(7, &(0..7).map(|i| (i, pose(1.))).collect::<Vec<_>>())
            .unwrap();
        world.publish(&tree);
        assert!(index.update(&mut members, &world, &tree, &[], 8).is_none());
        index
            .update(&mut members, &world, &tree, &[camera], 8)
            .unwrap();
        tree.update(7, &[(1, pose(-1.)), (4, pose(-1.))]).unwrap();
        world.publish(&tree);
        let edits = index.update(&mut members, &world, &tree, &[], 8).unwrap();
        assert_eq!(edits.iter().map(|m| m.index).collect::<Vec<_>>(), [0, 2, 3]);
        assert_eq!(index.dirty, [0, 2, 3]);
        tree.update(7, &[(4, pose(1.))]).unwrap();
        world.publish(&tree);
        tree.update(7, &[]).unwrap();
        world.publish(&tree);
        assert!(index.update(&mut members, &world, &tree, &[], 1).is_none());
        assert!(!members[0].selected);
        assert!(index.update(&mut members, &world, &tree, &[], 8).is_none());
        assert_eq!(
            index
                .update(&mut members, &world, &tree, &[camera], 8)
                .unwrap()
                .len(),
            2
        );
        index.reset();
        assert!(index.update(&mut members, &world, &tree, &[], 8).is_none());
    }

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
