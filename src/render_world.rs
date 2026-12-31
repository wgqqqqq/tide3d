//! Persistent per-view draw candidates. Transform slots belong to the current
//! tree traversal. Object identities, in contrast, survive a traversal reorder.
mod draws;
pub use draws::{DrawGroup, DrawPlan, DrawResolution, MatrixEdit};
mod extraction;
pub use extraction::{SceneEntry, SceneIndex};
mod frame;
pub use frame::{FrameChange, FrameChecks, FrameIndex, FrameMember, matches_frame, update_frame};
mod points;
pub use points::PointView;

use crate::{
    transform_tree::TransformTree,
    visibility::{Planes, intersects, world_sphere},
};

/// Local bound and shadow eligibility for an ordinary mesh.
#[derive(Clone, Copy, Debug, Default)]
pub struct Candidate {
    pub id: u32,
    pub sphere: [f64; 4],
    pub casts_shadow: bool,
}

#[derive(Default)]
struct Entry {
    input: Candidate,
    source: Option<(usize, u64)>,
    world: [f64; 4],
}

/// One entry per submitted row. Slots missing from the current traversal use
/// the host's normal visibility check. They must never reuse an old bound.
#[derive(Default)]
pub struct Selection {
    /// 0 means unresolved, 1 retained, 2 rejected.
    pub mask: Vec<u8>,
    pub transformed: usize,
    pub unresolved: usize,
}

/// Retained visibility lists for one transform tree. No scripting dependency.
/// Publish each successful tree update, even on frames without a culling pass.
#[derive(Default)]
pub struct RenderWorld {
    // Views share a single version vector. Bound the number of cached lists
    // even if a host creates temporary render targets every frame.
    views: [Vec<Entry>; 4],
    active: usize,
    versions: Vec<u64>,
    version: u64,
    // Even an idle publish replaces the tree's one-frame change list.
    publication: u64,
}

impl RenderWorld {
    /// Switch the candidate list for subsequent update and select calls.
    /// Each slot starts empty. The caller supplies all rows when reassigning
    /// a slot to another render target. The default list is slot 0.
    pub fn use_view(&mut self, slot: usize) -> Result<(), &'static str> {
        if slot >= self.views.len() {
            return Err("Invalid render view");
        }
        self.active = slot;
        Ok(())
    }

    /// Invalidates the affected bounds without duplicating local or world matrices.
    pub fn publish(&mut self, tree: &TransformTree) {
        self.publication = self.publication.wrapping_add(1);
        if tree.changed().is_empty() {
            return;
        }
        self.version = self.version.wrapping_add(1);
        if self.version == 0 {
            self.versions.clear();
            for row in self.views.iter_mut().flatten() {
                row.source = None;
            }
        }
        for &slot in tree.changed() {
            // Local and ancestor edits can cancel in world space. Keep the
            // batch revision and all its instance destinations in that case.
            if slot < self.versions.len() && tree.matrix_changes(slot).unwrap().world == 0 {
                continue;
            }
            if slot >= self.versions.len() {
                self.versions.resize(slot + 1, 0);
            }
            self.versions[slot] = self.version;
        }
    }

    /// Replace only edited rows. Added rows must be provided, in order.
    /// Reject malformed deltas before modifying the previous list.
    pub fn update(
        &mut self,
        count: usize,
        changes: &[(usize, Candidate)],
    ) -> Result<(), &'static str> {
        let mut next = self.views[self.active].len().min(count);
        let mut previous = None;
        for &(i, _) in changes {
            if i >= count || i > next || previous.is_some_and(|p| p >= i) {
                return Err("Invalid render world row");
            }
            if i == next {
                next += 1;
            }
            previous = Some(i);
        }
        if count != next {
            return Err("Missing render world rows");
        }
        self.views[self.active].resize_with(count, Entry::default);
        for &(i, input) in changes {
            self.views[self.active][i] = Entry {
                input,
                ..Entry::default()
            };
        }
        Ok(())
    }

    /// Re-evaluate the active frusta even when no candidates or transforms changed.
    pub fn select(
        &mut self,
        tree: &TransformTree,
        mut resolve: impl FnMut(u32) -> Option<usize>,
        camera: &Planes,
        shadow: Option<&Planes>,
    ) -> Selection {
        let mut result = Selection {
            mask: Vec::with_capacity(self.views[self.active].len()),
            ..Selection::default()
        };
        for row in &mut self.views[self.active] {
            let Some((slot, matrix)) =
                resolve(row.input.id).and_then(|s| tree.world(s).map(|m| (s, m)))
            else {
                row.source = None;
                result.mask.push(0);
                result.unresolved += 1;
                continue;
            };
            let source = self.versions.get(slot).map(|&v| (slot, v));
            if source.is_none() || row.source != source {
                row.world = world_sphere(row.input.sphere, matrix);
                row.source = source;
                result.transformed += 1;
            }
            let caster = if row.input.casts_shadow { shadow } else { None };
            result.mask.push(if intersects(camera, caster, row.world) {
                1
            } else {
                2
            });
        }
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::transform_tree::Transform;

    #[test]
    fn skipped_pass_reorder_camera_and_sparse_bounds() {
        let mut tree = TransformTree::default();
        let mut world = RenderWorld::default();
        let pose = |x| Transform {
            translation: [x, 0., 0.],
            ..Transform::default()
        };
        let mesh = |id, x| Candidate {
            id,
            sphere: [x, 0., 0., 0.5],
            casts_shadow: true,
        };
        let mut planes = [[0.; 4]; 6];
        planes[0] = [-1., 0., 0., 1.];
        tree.update(2, &[(0, pose(0.)), (1, pose(3.))]).unwrap();
        world.publish(&tree);
        world
            .update(2, &[(0, mesh(1, 0.)), (1, mesh(2, 0.))])
            .unwrap();
        let same = |id| Some(id as usize - 1);
        let a = world.select(&tree, same, &planes, None);
        assert_eq!(a.mask, [1, 2]);
        assert_eq!(a.transformed, 2);
        let mut shifted = planes;
        shifted[0][3] = 5.;
        let b = world.select(&tree, same, &planes, Some(&shifted));
        assert_eq!(b.mask, [1, 1]);
        assert_eq!(b.transformed, 0);
        tree.update(2, &[(1, pose(0.5))]).unwrap();
        world.publish(&tree);
        tree.update(2, &[]).unwrap();
        world.publish(&tree);
        let moved = world.select(&tree, same, &planes, None);
        assert_eq!(moved.transformed, 1);
        assert_eq!(moved.mask, [1, 1]);
        assert!(world.update(4, &[(3, mesh(3, 0.))]).is_err());
        world.update(2, &[(0, mesh(1, 1.25))]).unwrap();
        let swapped = world.select(&tree, |i| Some(2 - i as usize), &planes, None);
        assert_eq!(swapped.mask, [2, 1]);
        let absent = world.select(&tree, |_| None, &planes, None);
        assert_eq!(absent.mask, [0, 0]);
        assert_eq!(absent.unresolved, 2);
        world.update(0, &[]).unwrap();
        assert!(world.update(1, &[]).is_err());
    }
}

#[test]
fn views_reuse_independent_rows_with_shared_transform_versions() {
    let mut scene = TransformTree::default();
    let mut world = RenderWorld::default();
    let mut planes = [[0.; 4]; 6];
    planes[0] = [-1., 0., 0., 1.];
    let pose = |x| crate::transform_tree::Transform {
        translation: [x, 0., 0.],
        ..Default::default()
    };
    scene.update(1, &[(0, pose(0.))]).unwrap();
    world.publish(&scene);
    for view in [0, 1] {
        world.use_view(view).unwrap();
        world
            .update(
                1,
                &[(
                    0,
                    Candidate {
                        id: 1,
                        sphere: [view as f64 * 3., 0., 0., 0.5],
                        casts_shadow: false,
                    },
                )],
            )
            .unwrap();
        let sel = world.select(&scene, |_| Some(0), &planes, None);
        assert_eq!(sel.mask, [view as u8 + 1]);
    }
    assert!(world.use_view(4).is_err());
    world.use_view(0).unwrap();
    assert_eq!(
        world.select(&scene, |_| Some(0), &planes, None).transformed,
        0
    );
    scene.update(1, &[(0, pose(-3.))]).unwrap();
    world.publish(&scene);
    for view in [0, 1] {
        world.use_view(view).unwrap();
        world.update(1, &[]).unwrap();
        let sel = world.select(&scene, |_| Some(0), &planes, None);
        assert_eq!(sel.transformed, 1);
        assert_eq!(sel.mask, [1]);
    }
}
