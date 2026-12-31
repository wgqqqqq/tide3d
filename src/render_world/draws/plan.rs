//! A view owns its draw order, while transform slots belong to the tree.
//! Index all destinations of a slot, including meshes drawn in several groups.
//! Keep the previous stamps in DrawGroup so a skipped view can always recover.
use super::{DrawGroup, MatrixEdit, RenderWorld, TransformTree};
use std::ops::Range;

const END: usize = usize::MAX;

struct Destination {
    draw: usize,
    row: usize,
    slot: usize,
    next: usize,
}

/// Persistent draw membership and per-submission matrix edits for one tree.
/// Keep a separate plan per renderer/view. Discard it on submission failure.
#[derive(Default)]
pub struct DrawPlan {
    groups: Vec<DrawGroup>,
    ranges: Vec<Range<usize>>,
    edits: Vec<MatrixEdit>,
    // Sorted draw ordinals, distinct from the individual dirty instance rows.
    changed_draws: Vec<usize>,
    // Flat intrusive lists avoid a separate heap allocation per transform.
    heads: Vec<usize>,
    destinations: Vec<Destination>,
    dirty: Vec<usize>,
    // A layout edit invalidates destination offsets, but not the tree slots
    // of surviving members. Keep that lifetime separate from publication.
    binding: Option<u64>,
    publication: Option<u64>,
}

/// Number of instance rows looked up by identity or reused through the index.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct DrawResolution {
    pub resolved: usize,
    pub indexed: usize,
}

impl DrawPlan {
    /// Set the number of draws. Supply each new draw's members with replace.
    pub fn resize(&mut self, count: usize) {
        if count != self.groups.len() {
            self.publication = None;
            self.changed_draws.clear();
            self.groups.resize_with(count, DrawGroup::default);
            self.ranges.resize(count, 0..0);
        }
    }

    /// A new member order forces every row of this draw to be submitted.
    pub fn replace(&mut self, draw: usize, ids: impl IntoIterator<Item = u32>) {
        self.publication = None;
        self.groups[draw].replace(ids);
    }

    /// Resolve after publishing the tree. Change topology whenever the
    /// entity-to-slot mapping changes, even if no matrix was written.
    /// Returns None on a missing identity. Submit no draws in that case.
    pub fn update(
        &mut self,
        world: &RenderWorld,
        tree: &TransformTree,
        topology: u64,
        mut resolve: impl FnMut(u32) -> Option<usize>,
    ) -> Option<DrawResolution> {
        self.edits.clear();
        // Only ranges touched in the previous update can be nonempty.
        // Avoid both clearing and rescanning the complete command list.
        for draw in self.changed_draws.drain(..) {
            self.ranges[draw] = 0..0;
        }
        let bound = self.binding.take() == Some(topology);
        let previous = self.publication.take();
        let stats = if let Some(frame) = previous.filter(|_| bound) {
            if frame != world.publication {
                // Skipped publications lose the change list, not the destination
                // index. Compare all stamps without rebuilding any links.
                let skipped = frame.checked_add(1) != Some(world.publication);
                if self.patch(world, tree, skipped).is_none() {
                    self.reject();
                    return None;
                }
            }
            DrawResolution {
                indexed: self.destinations.len(),
                resolved: 0,
            }
        } else {
            let mut indexed = 0;
            self.heads.clear();
            self.destinations.clear();
            for (draw, group) in self.groups.iter_mut().enumerate() {
                let first = self.edits.len();
                let mut row = 0;
                if !group.update_slots(
                    world,
                    tree,
                    |id, published| {
                        let slot = if let Some(slot) = published.filter(|_| bound) {
                            indexed += 1;
                            slot
                        } else {
                            resolve(id)?
                        };
                        // Validate before using the slot to grow the index.
                        tree.world(slot)?;
                        if slot >= self.heads.len() {
                            self.heads.resize(slot + 1, END);
                        }
                        let next =
                            std::mem::replace(&mut self.heads[slot], self.destinations.len());
                        self.destinations.push(Destination {
                            draw,
                            row,
                            slot,
                            next,
                        });
                        row += 1;
                        Some(slot)
                    },
                    &mut self.edits,
                ) {
                    self.reject();
                    return None;
                }
                if first != self.edits.len() {
                    self.ranges[draw] = first..self.edits.len();
                    self.changed_draws.push(draw);
                } else {
                    // A resize can keep ranges from the old layout.
                    self.ranges[draw] = 0..0;
                }
            }
            DrawResolution {
                indexed,
                resolved: self.destinations.len() - indexed,
            }
        };
        self.binding = Some(topology);
        self.publication = Some(world.publication);
        Some(stats)
    }

    /// Draw ordinals with new matrices in the last successful update.
    /// Returned in submission order, with each draw listed at most once.
    pub fn changed_draws(&self) -> &[usize] {
        if self.publication.is_some() {
            &self.changed_draws
        } else {
            &[]
        }
    }

    /// Sorted edits for a draw in the last successful update.
    pub fn edits(&self, draw: usize) -> &[MatrixEdit] {
        if self.publication.is_none() {
            return &[];
        }
        &self.edits[self.ranges[draw].clone()]
    }

    // A failed patch or rebuild might have advanced earlier stamps
    // without a submit. A retry must include those edits again.
    fn reject(&mut self) {
        for group in &mut self.groups {
            for member in &mut group.members {
                member.published = None;
            }
        }
        self.edits.clear();
    }

    fn patch_groups(&mut self, world: &RenderWorld, tree: &TransformTree) -> Option<()> {
        for (draw, group) in self.groups.iter_mut().enumerate() {
            let first = self.edits.len();
            for (row, member) in group.members.iter_mut().enumerate() {
                // A complete binding is guaranteed by update. A missing
                // version must still reject the entire submission.
                let (slot, published) = member.published.as_mut()?;
                let version = *world.versions.get(*slot)?;
                if *published != version {
                    self.edits.push((row, tree.world(*slot)?.map(|v| v as f32)));
                    *published = version;
                }
            }
            if first != self.edits.len() {
                self.changed_draws.push(draw);
                self.ranges[draw] = first..self.edits.len();
            }
        }
        Some(())
    }

    fn patch(&mut self, world: &RenderWorld, tree: &TransformTree, skipped: bool) -> Option<()> {
        self.dirty.clear();
        // Stop expanding links as soon as a direct ordered walk is cheaper.
        // Dense motion needs no temporary copy of every destination index,
        // while offscreen or non-drawn tree edits stay on the sparse path.
        let limit = self.destinations.len() / 4;
        if skipped {
            return self.patch_groups(world, tree);
        }
        'slots: for &slot in tree.changed() {
            let mut cursor = self.heads.get(slot).copied().unwrap_or(END);
            while cursor != END {
                self.dirty.push(cursor);
                if self.dirty.len() > limit {
                    break 'slots;
                }
                cursor = self.destinations[cursor].next;
            }
        }
        let mut write = |dst: &Destination| {
            let member = &mut self.groups[dst.draw].members[dst.row];
            let stamp = (dst.slot, *world.versions.get(dst.slot)?);
            if member.published == Some(stamp) {
                return Some(());
            }
            let matrix = tree.world(dst.slot)?;
            let range = &mut self.ranges[dst.draw];
            if range.start == range.end {
                self.changed_draws.push(dst.draw);
                range.start = self.edits.len();
            }
            self.edits.push((dst.row, matrix.map(|x| x as f32)));
            range.end = self.edits.len();
            member.published = Some(stamp);
            Some(())
        };
        if self.dirty.len() > limit {
            self.patch_groups(world, tree)
        } else {
            // Tree slots are ordered. Only sort if draw membership or a
            // repeated transform actually changed that order.
            if !self.dirty.is_sorted() {
                self.dirty.sort_unstable();
            }
            self.dirty
                .iter()
                .try_for_each(|&i| write(&self.destinations[i]))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::transform_tree::Transform;

    fn pose(i: usize, t: usize) -> Transform {
        Transform {
            parent: (i == 1 || i == 2).then_some(0),
            translation: [i as f64, t as f64, 0.],
            ..Default::default()
        }
    }

    #[test]
    fn sparse_and_dense_plans_match_full_resolution_even_across_skipped_views() {
        let mut tree = TransformTree::default();
        let mut world = RenderWorld::default();
        let mut plan = DrawPlan::default();
        let mut reference = [DrawGroup::default(), DrawGroup::default()];
        plan.resize(2);
        // Reversed instance order plus repeated transforms within and across draws.
        for (i, ids) in [
            (0, (0..64).rev().collect::<Vec<u32>>()),
            (1, vec![3, 0, 2, 0]),
        ] {
            plan.replace(i, ids.iter().copied());
            reference[i].replace(ids);
        }
        for t in 0..64 {
            let changes: Vec<_> = (0..64)
                .filter(|&i| t % 9 == 0 || (t % 4 != 3 && i == (t * 7) % 17))
                .map(|i| (i, pose(i, t)))
                .collect();
            tree.update(64, &changes).unwrap();
            world.publish(&tree);
            if t == 9 {
                continue;
            }
            let generation = u64::from(t >= 23);
            let slot = |id: u32| {
                Some(if generation == 0 {
                    id as usize
                } else {
                    63 - id as usize
                })
            };
            let mut calls = 0;
            let stats = plan
                .update(&world, &tree, generation, |id| {
                    calls += 1;
                    slot(id)
                })
                .unwrap();
            // A skipped publication must compare versions, not rebind identities.
            let rebound = matches!(t, 0 | 23);
            assert_eq!(calls, if rebound { 68 } else { 0 });
            assert_eq!(stats.resolved, calls);
            assert_eq!(stats.indexed, 68 - calls);
            let mut changed = vec![];
            for (i, group) in reference.iter_mut().enumerate() {
                let mut edits = vec![];
                assert!(group.update(&world, &tree, slot, &mut edits));
                assert_eq!(plan.edits(i), edits, "tick {t} draw {i}");
                if !edits.is_empty() {
                    changed.push(i);
                }
            }
            assert_eq!(plan.changed_draws(), changed, "tick {t}");
            // A second submission of one publication cannot replay prior edits.
            plan.update(&world, &tree, generation, |_| panic!("unexpected rebind"))
                .unwrap();
            assert!(plan.edits(0).is_empty() && plan.edits(1).is_empty());
        }
    }

    #[test]
    fn layout_edits_rebind_only_replaced_rows_and_reindex_moved_destinations() {
        let mut tree = TransformTree::default();
        let mut world = RenderWorld::default();
        tree.update(3, &[(0, pose(0, 1)), (1, pose(1, 1)), (2, pose(2, 1))])
            .unwrap();
        world.publish(&tree);
        let mut plan = DrawPlan::default();
        plan.resize(2);
        plan.replace(0, [0, 1]);
        plan.replace(1, [2]);
        plan.update(&world, &tree, 0, |id| Some(id as usize))
            .unwrap();
        plan.replace(0, [1]);
        let stats = plan
            .update(&world, &tree, 0, |id| (id == 1).then_some(1))
            .unwrap();
        assert_eq!(
            stats,
            DrawResolution {
                resolved: 1,
                indexed: 1
            }
        );
        assert_eq!(plan.changed_draws(), [0]);
        tree.update(3, &[(2, pose(2, 6))]).unwrap();
        world.publish(&tree);
        plan.update(&world, &tree, 0, |_| panic!("unexpected rebind"))
            .unwrap();
        assert_eq!(plan.changed_draws(), [1]);
        assert_eq!(plan.edits(1)[0].1[13], 7.);
    }

    #[test]
    fn invalid_identity_retry_and_row_replacement_do_not_inherit_old_destinations() {
        let mut tree = TransformTree::default();
        let mut world = RenderWorld::default();
        tree.update(2, &[(0, pose(0, 1)), (1, pose(1, 1))]).unwrap();
        world.publish(&tree);
        let mut plan = DrawPlan::default();
        plan.resize(2);
        plan.replace(0, [1]);
        plan.replace(1, [0]);
        assert!(
            plan.update(&world, &tree, 0, |id| (id == 1).then_some(1))
                .is_none()
        );
        assert!(plan.changed_draws().is_empty());
        assert!(plan.edits(0).is_empty());
        let bind = |id| Some(id as usize);
        plan.update(&world, &tree, 0, bind).unwrap();
        assert_eq!(plan.changed_draws(), [0, 1]);
        assert_eq!(plan.edits(0)[0].1[13], 2.);
        assert_eq!(plan.edits(1)[0].1[13], 1.);
        plan.resize(1);
        assert!(plan.changed_draws().is_empty());
        plan.update(&world, &tree, 0, bind).unwrap();
        assert!(plan.edits(0).is_empty());
        assert!(plan.changed_draws().is_empty());
        plan.replace(0, [0]);
        plan.update(&world, &tree, 0, bind).unwrap();
        assert_eq!(plan.edits(0)[0].1[13], 1.);
        tree.update(2, &[(1, pose(1, 3))]).unwrap();
        world.publish(&tree);
        plan.update(&world, &tree, 0, bind).unwrap();
        assert!(plan.edits(0).is_empty());
    }

    #[test]
    fn offscreen_tree_changes_stay_on_sparse_draw_path() {
        let mut tree = TransformTree::default();
        let mut world = RenderWorld::default();
        let mut plan = DrawPlan::default();
        let initial: Vec<_> = (0..128).map(|i| (i, pose(i, 0))).collect();
        tree.update(128, &initial).unwrap();
        world.publish(&tree);
        plan.resize(1);
        plan.replace(0, 0..32u32);
        plan.update(&world, &tree, 0, |id| Some(id as usize))
            .unwrap();
        // Mutate 96 non-drawn slots plus only 2 drawn slots (> 32/4 tree changes,
        // but only 2 affected destinations).
        let mut changes = vec![(3, pose(3, 5)), (17, pose(17, 5))];
        changes.extend((32..128).map(|i| (i, pose(i, 5))));
        tree.update(128, &changes).unwrap();
        world.publish(&tree);
        plan.update(&world, &tree, 0, |_| panic!("unexpected rebind"))
            .unwrap();
        assert_eq!(plan.changed_draws(), [0]);
        assert_eq!(plan.edits(0).len(), 2);
        assert_eq!(plan.edits(0)[0].0, 3);
        assert_eq!(plan.edits(0)[1].0, 17);
    }
}
