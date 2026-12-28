//! Many instances can share a single node, including its parent and visibility.
use crate::{
    Batch, Draw, Geometry, Instance, Mat4, MaterialId, NodeId, Object, Scene, object::rgb,
};

impl Instance {
    /// Identity transform with a 0xRRGGBB sRGB tint and the default material.
    pub fn new(hex: u32) -> Self {
        let [r, g, b] = rgb(hex);
        Self {
            matrix: Mat4::IDENTITY.to_cols_array(),
            color: [r, g, b, 255],
        }
    }

    /// Set the local translation, preserving the linear transform.
    pub fn at(mut self, x: f32, y: f32, z: f32) -> Self {
        self.matrix[12..15].copy_from_slice(&[x, y, z]);
        self
    }

    /// Multiply the three local axes by the supplied scale factors.
    pub fn scale(mut self, x: f32, y: f32, z: f32) -> Self {
        let mut matrix = Mat4::from_cols_array(&self.matrix);
        matrix.x_axis *= x;
        matrix.y_axis *= y;
        matrix.z_axis *= z;
        self.matrix = matrix.to_cols_array();
        self
    }

    pub fn material(mut self, id: MaterialId) -> Self {
        self.color[3] = id.0;
        self
    }

    /// Pre-multiply this instance by a local-to-parent transform.
    pub fn transformed(mut self, world: Mat4) -> Self {
        self.matrix = (world * Mat4::from_cols_array(&self.matrix)).to_cols_array();
        self
    }
}

pub(super) struct Packed {
    pub(super) batch: usize,
    start: usize,
    count: usize,
    // A visible set with identity world transform uses its batch range as
    // its only storage. Otherwise keep local data for exact re-composition.
    locals: Option<Vec<Instance>>,
}

impl Packed {
    pub(super) fn append(&mut self, batches: &mut [Batch], world: Mat4) {
        let instances = &mut batches[self.batch].instances;
        self.start = instances.len();
        if world == Mat4::IDENTITY {
            let mut locals = self.locals.take().unwrap();
            if instances.is_empty() && locals.capacity() >= instances.capacity() {
                *instances = locals;
            } else {
                instances.append(&mut locals);
            }
        } else {
            let locals = self.locals.as_ref().unwrap();
            instances.extend(locals.iter().map(|i| i.transformed(world)));
        }
    }

    // Before repacking, recover any ranges stored solely in the old batch.
    // Hiding a standalone identity set simply moves its allocation.
    pub(super) fn detach(&mut self, batches: &mut [Batch]) {
        let batch = &mut batches[self.batch];
        if batch.repack && self.locals.is_none() {
            let instances = &mut batch.instances;
            self.locals = Some(if self.count == 0 {
                Vec::new()
            } else if self.count == instances.len() {
                std::mem::take(instances)
            } else {
                instances[self.start..self.start + self.count].to_vec()
            });
        }
    }

    pub(super) fn transform(&mut self, batches: &mut [Batch], world: Mat4, revision: u64) {
        let batch = &mut batches[self.batch];
        if batch.repack || self.count == 0 {
            return;
        }
        let range = &mut batch.instances[self.start..self.start + self.count];
        if world == Mat4::IDENTITY {
            let Some(locals) = self.locals.take() else {
                return;
            };
            range.copy_from_slice(&locals);
        } else {
            let locals = self.locals.get_or_insert_with(|| range.to_vec());
            for (target, local) in range.iter_mut().zip(locals) {
                *target = local.transformed(world);
            }
        }
        batch.record_span(revision, self.start, self.count);
    }
}

impl Scene {
    /// Create a fixed number of instances sharing one node. `make` receives
    /// each local index once in ascending order.
    ///
    /// ```
    /// use tide3d_core::{Geometry, Instance, Scene};
    /// let mut scene = Scene::new();
    /// let trees = scene.add_instances(Geometry::Cone, 1000, |i| {
    ///     Instance::new(0x338844).at(i as f32, 0., 0.).scale(1., 3., 1.)
    /// });
    /// scene.instanced(trees).set_color_at(12, 0xe9bd64);
    /// scene.object(trees).rotate_y(0.2);
    /// assert_eq!(scene.batches()[0].instances.len(), 1000);
    /// ```
    pub fn add_instances(
        &mut self,
        geometry: Geometry,
        count: usize,
        make: impl FnMut(usize) -> Instance,
    ) -> NodeId {
        self.add_packed(None, geometry, count, make)
    }

    /// Like [Scene::add_instances], with a parent in this scene.
    pub fn add_instances_to(
        &mut self,
        parent: NodeId,
        geometry: Geometry,
        count: usize,
        make: impl FnMut(usize) -> Instance,
    ) -> NodeId {
        self.index(parent);
        self.add_packed(Some(parent), geometry, count, make)
    }

    fn add_packed(
        &mut self,
        parent: Option<NodeId>,
        geometry: Geometry,
        count: usize,
        make: impl FnMut(usize) -> Instance,
    ) -> NodeId {
        let locals = (0..count).map(make).collect();
        self.refresh();
        let id = match parent {
            Some(parent) => self.add_to(parent, Object::group()),
            None => self.add(Object::group()),
        };
        let batch = self.batch_for(geometry);
        let mut set = Packed {
            batch,
            start: 0,
            count,
            locals: Some(locals),
        };
        let node = &mut self.nodes[id.index];
        node.draw = Draw::Packed(self.packed.len());
        if node.shown {
            set.append(&mut self.batches, node.world);
            if count > 0 {
                self.batches[batch].invalidate(self.revision);
            }
        }
        self.packed.push(set);
        id
    }

    /// Edit a set created by [Scene::add_instances] or [Scene::add_instances_to].
    /// Panics if the node is from another scene or is not an instance set.
    pub fn instanced(&mut self, id: NodeId) -> InstancesMut<'_> {
        let index = self.index(id);
        let Draw::Packed(set) = self.nodes[index].draw else {
            panic!("expected an instance set");
        };
        self.refresh();
        let set = &mut self.packed[set];
        InstancesMut {
            batch: &mut self.batches[set.batch],
            set,
            revision: &mut self.revision,
            world: self.nodes[index].world,
            shown: self.nodes[index].shown,
        }
    }
}

/// Edits use stable, zero-based indices relative to this set. Passing an index
/// greater than or equal to [InstancesMut::len] panics.
pub struct InstancesMut<'a> {
    set: &'a mut Packed,
    batch: &'a mut Batch,
    revision: &'a mut u64,
    world: Mat4,
    shown: bool,
}

impl InstancesMut<'_> {
    pub(super) fn visible_instances(&self) -> (Geometry, &[Instance]) {
        let range = self.set.start..self.set.start + self.set.count;
        let instances = if self.shown {
            &self.batch.instances[range]
        } else {
            &[][..]
        };
        (self.batch.geometry, instances)
    }

    pub fn len(&self) -> usize {
        self.set.count
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    /// Return the local instance, even if the node or an ancestor is hidden.
    pub fn get(&self, index: usize) -> Instance {
        assert!(index < self.len(), "instance index out of bounds");
        match &self.set.locals {
            Some(locals) => locals[index],
            None => self.batch.instances[self.set.start + index],
        }
    }

    fn edit(&mut self, index: usize, change: impl FnOnce(Instance) -> Instance) -> &mut Self {
        let old = self.get(index);
        let instance = change(old);
        if instance == old {
            return self;
        }
        *self.revision += 1;
        if let Some(locals) = &mut self.set.locals {
            locals[index] = instance;
        }
        if self.shown {
            let slot = self.set.start + index;
            self.batch.instances[slot] = if self.world == Mat4::IDENTITY {
                instance
            } else {
                instance.transformed(self.world)
            };
            self.batch.record(*self.revision, slot);
        }
        self
    }

    pub fn set_at(&mut self, index: usize, instance: Instance) -> &mut Self {
        self.edit(index, |_| instance)
    }

    pub fn set_matrix_at(&mut self, index: usize, matrix: Mat4) -> &mut Self {
        self.edit(index, |mut instance| {
            instance.matrix = matrix.to_cols_array();
            instance
        })
    }

    pub fn set_position_at(&mut self, index: usize, x: f32, y: f32, z: f32) -> &mut Self {
        self.edit(index, |instance| instance.at(x, y, z))
    }

    pub fn set_color_at(&mut self, index: usize, hex: u32) -> &mut Self {
        self.edit(index, |mut instance| {
            instance.color[..3].copy_from_slice(&rgb(hex));
            instance
        })
    }

    pub fn set_material_at(&mut self, index: usize, id: MaterialId) -> &mut Self {
        self.edit(index, |instance| instance.material(id))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Vec3;

    #[test]
    fn million_instances_use_one_node_one_buffer_and_sparse_updates() {
        const N: usize = 1_000_000;
        let mut scene = Scene::new();
        let id = scene.add_instances(Geometry::Box, N, |i| {
            Instance::new(0xaabbcc).at(i as f32, 0., 0.)
        });
        assert_eq!(scene.nodes.len(), 1);
        assert!(scene.packed[0].locals.is_none());
        assert_eq!(scene.instanced(id).len(), N);
        let storage = scene.instances().as_ptr();
        let previous = scene.batches()[0].revision();
        scene
            .instanced(id)
            .set_position_at(0, -1., 2., 0.)
            .set_material_at(N - 1, MaterialId(0))
            .set_color_at(N - 1, 0x112233);
        let batch = &scene.batches()[0];
        assert_eq!(batch.changes_since(previous), Some([0, N - 1].as_slice()));
        assert_eq!(batch.instances.as_ptr(), storage);
        assert_eq!(batch.instances[0].matrix[12], -1.);
        assert_eq!(batch.instances[N - 1].color, [0x11, 0x22, 0x33, 0]);
        let revision = scene.revision();
        scene
            .instanced(id)
            .set_position_at(0, -1., 2., 0.)
            .set_color_at(N - 1, 0x112233);
        assert_eq!(scene.revision(), revision);

        let other = scene.add(Object::cone(0));
        scene.object(other).set_visible(false);
        assert_eq!(scene.instances().as_ptr(), storage);
        assert!(scene.packed[0].locals.is_none());
        scene.object(id).set_visible(false);
        assert!(scene.instances().is_empty());
        assert_eq!(scene.packed[0].locals.as_ref().unwrap().as_ptr(), storage);
        scene.object(id).set_visible(true);
        assert_eq!(scene.instances().as_ptr(), storage);
        assert_eq!(scene.instances()[N - 1].color, [0x11, 0x22, 0x33, 0]);
    }

    #[test]
    fn mixed_nodes_preserve_order_and_slots_across_repacking() {
        let mut scene = Scene::new();
        let first = scene.add(Object::cube(1));
        let a = scene.add_instances(Geometry::Box, 3, |i| Instance::new(i as u32 + 2));
        let middle = scene.add(Object::cube(5));
        let b = scene.add_instances(Geometry::Box, 2, |i| Instance::new(i as u32 + 6));
        let empty = scene.add_instances(Geometry::Box, 0, |_| unreachable!());
        let colors = |s: &mut Scene| s.instances().iter().map(|i| i.color[2]).collect::<Vec<_>>();
        assert!(scene.instanced(empty).is_empty());
        assert_eq!(colors(&mut scene), [1, 2, 3, 4, 5, 6, 7]);
        scene.set_visible(first, false);
        scene.set_visible(a, false);
        scene.object(middle).set_color(8);
        assert_eq!(colors(&mut scene), [8, 6, 7]);
        let before = scene.batches()[0].revision();
        scene.instanced(a).set_color_at(2, 9);
        assert_eq!(scene.batches()[0].revision(), before);
        scene.instanced(b).set_at(0, Instance::new(10));
        assert_eq!(
            scene.batches()[0].changes_since(before),
            Some([1].as_slice())
        );
        assert_eq!(colors(&mut scene), [8, 10, 7]);
        scene.set_visible(a, true);
        scene.set_visible(middle, false);
        scene.set_visible(first, true);
        assert_eq!(colors(&mut scene), [1, 2, 3, 9, 10, 7]);
        let before = scene.batches()[0].revision();
        scene.object(a).set_position(5., 0., 0.);
        scene.instanced(b).set_color_at(1, 11);
        assert_eq!(
            scene.batches()[0].changes_since(before),
            Some([1, 2, 3, 5].as_slice())
        );
        assert_eq!(scene.instances()[4].matrix[12], 0.);
        assert_eq!(scene.instances()[1].matrix[12], 5.);
        assert_eq!(colors(&mut scene), [1, 2, 3, 9, 10, 11]);
    }

    #[test]
    fn local_transforms_survive_ancestor_visibility_and_singular_world_matrices() {
        let mut scene = Scene::new();
        let parent = scene.add(Object::group().at(10., 0., 0.).visible(false));
        let original = Instance::new(0xff00dd).scale(2., 3., 4.).at(2., 1., 0.);
        let id = scene.add_instances_to(parent, Geometry::Box, 2, |_| original);
        let child = scene.add_to(id, Object::group().at(3., 0., 0.));
        assert!(!scene.is_visible(id));
        assert!(!scene.is_visible(child));
        assert!(scene.object(id).visible());
        assert_eq!(scene.world_matrix(child).w_axis.x, 13.);
        scene.object(id).set_position(1., 0., 0.);
        scene.set_visible(parent, true);
        assert!(scene.is_visible(child));
        assert_eq!(scene.instances()[0], original.at(13., 1., 0.));
        assert_eq!(scene.instanced(id).get(0), original);
        scene.object(parent).set_scale(0., 1., 1.);
        assert_eq!(scene.instances()[0].matrix[12], 10.);
        scene
            .instanced(id)
            .set_position_at(0, 8., 1., 0.)
            .set_matrix_at(1, Mat4::from_translation(Vec3::X));
        assert_eq!(scene.instances()[0].matrix[12], 10.);
        scene
            .object(parent)
            .set_visible(false)
            .set_scale(1., 1., 1.);
        scene.instanced(id).set_color_at(0, 0);
        assert!(!scene.is_visible(id));
        scene.set_local(parent, Mat4::IDENTITY);
        scene.set_local(id, Mat4::IDENTITY);
        scene.set_visible(parent, true);
        let local = Instance::new(0).scale(2., 3., 4.).at(8., 1., 0.);
        assert_eq!(scene.instances()[0], local);
        assert_eq!(scene.instances()[1], Instance::new(0xff00dd).at(1., 0., 0.));
        assert!(scene.packed[0].locals.is_none());
        scene.object(id).rotate_y(1.);
        let world = scene.world_matrix(id);
        assert_eq!(scene.instances()[0], local.transformed(world));
        scene.set_local(id, Mat4::IDENTITY);
        assert_eq!(scene.instances()[0], local);
        assert!(scene.packed[0].locals.is_none());
    }

    #[test]
    #[should_panic(expected = "instance index out of bounds")]
    fn indices_cannot_write_into_an_adjacent_range() {
        let mut scene = Scene::new();
        let set = scene.add_instances(Geometry::Plane, 1, |_| Instance::new(0));
        scene.add(Object::plane(0));
        scene.instanced(set).set_color_at(1, 0xffffff);
    }

    #[test]
    #[should_panic(expected = "different scene")]
    fn instance_editor_rejects_foreign_handles() {
        let id = Scene::new().add_instances(Geometry::Torus, 0, |_| unreachable!());
        Scene::new().instanced(id);
    }

    #[test]
    #[should_panic(expected = "expected an instance set")]
    fn instance_editor_rejects_single_objects() {
        let mut scene = Scene::new();
        let id = scene.add(Object::cube(0));
        scene.instanced(id);
    }
}
