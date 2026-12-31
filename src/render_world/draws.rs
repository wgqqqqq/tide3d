//! Persistent membership for ordinary, rigid mesh draws. The renderer owns
//! packed instance data. Keep only entity references and the last published
//! transform revision here, never another copy of world matrices.
mod plan;
use super::RenderWorld;
use crate::transform_tree::TransformTree;
pub use plan::{DrawPlan, DrawResolution};

#[derive(Default)]
pub struct DrawGroup {
    members: Vec<Member>,
}

struct Member {
    id: u32,
    published: Option<(usize, u64)>,
}

/// Destination instance slot and its world transform in column order.
pub type MatrixEdit = (usize, [f32; 16]);

impl DrawGroup {
    /// A changed draw layout replaces the entity list. Its first update
    /// supplies every matrix, even if the tree did not move.
    pub fn replace(&mut self, ids: impl IntoIterator<Item = u32>) {
        self.members.clear();
        self.members.extend(ids.into_iter().map(|id| Member {
            id,
            published: None,
        }));
    }

    /// Append changed rows in instance order. Call after RenderWorld::publish.
    /// Resolve by identity on every update: slot order may change between views.
    /// If an id cannot be resolved, no partial output survives. Discard the
    /// group on failed submission so the next update publishes a full layout.
    pub fn update(
        &mut self,
        world: &RenderWorld,
        tree: &TransformTree,
        mut resolve: impl FnMut(u32) -> Option<usize>,
        output: &mut Vec<MatrixEdit>,
    ) -> bool {
        self.update_slots(world, tree, |id, _| resolve(id), output)
    }

    // Only a DrawPlan can vouch for an unchanged slot topology.
    fn update_slots(
        &mut self,
        world: &RenderWorld,
        tree: &TransformTree,
        mut resolve: impl FnMut(u32, Option<usize>) -> Option<usize>,
        output: &mut Vec<MatrixEdit>,
    ) -> bool {
        let first = output.len();
        for (index, member) in self.members.iter_mut().enumerate() {
            let Some((slot, matrix)) = resolve(member.id, member.published.map(|(slot, _)| slot))
                .and_then(|s| tree.world(s).map(|m| (s, m)))
            else {
                output.truncate(first);
                for m in &mut self.members {
                    m.published = None;
                }
                return false;
            };
            let stamp = world.versions.get(slot).map(|&v| (slot, v));
            if stamp.is_none() || stamp != member.published {
                output.push((index, matrix.map(|x| x as f32)));
                member.published = stamp;
            }
        }
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::transform_tree::Transform;
    #[test]
    fn draws_track_identity_and_skipped_frames_and_recover_from_missing_slots() {
        let pose = |x| Transform {
            translation: [x, 1., 2.],
            ..Default::default()
        };
        let mut tree = TransformTree::default();
        let mut world = RenderWorld::default();
        tree.update(2, &[(0, pose(1.)), (1, pose(2.))]).unwrap();
        world.publish(&tree);
        let mut group = DrawGroup::default();
        group.replace([10, 11]);
        let slot = |id| Some((id - 10u32) as usize);
        let mut out = vec![];
        assert!(group.update(&world, &tree, slot, &mut out));
        assert_eq!(out.len(), 2);
        out.clear();
        assert!(group.update(&world, &tree, slot, &mut out));
        assert!(out.is_empty());
        tree.update(2, &[(1, pose(3.))]).unwrap();
        world.publish(&tree);
        tree.update(2, &[]).unwrap();
        world.publish(&tree);
        assert!(group.update(&world, &tree, slot, &mut out));
        assert_eq!((out.len(), out[0].0, out[0].1[12]), (1, 1, 3.));
        out.clear();
        assert!(!group.update(&world, &tree, |id| (id == 10).then_some(1), &mut out));
        assert!(out.is_empty());
        assert!(group.update(&world, &tree, slot, &mut out));
        assert_eq!(out.len(), 2);
        out.clear();
        assert!(group.update(&world, &tree, |id| Some(1 - slot(id).unwrap()), &mut out));
        assert_eq!(out.len(), 2);
        assert_eq!(out[0].1[12], 3.);
    }
}
