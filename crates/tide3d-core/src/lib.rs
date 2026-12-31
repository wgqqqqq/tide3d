//! Parent-first scene graph. No GPU, browser, event loop or JS runtime.
#![forbid(unsafe_code)]
mod batch;
mod behavior;
mod geometry;
mod instanced;
mod mesh;
pub mod meshlet;
mod object;
mod pick;
mod three;
mod transform_program;
pub use batch::Batch;
pub use behavior::{BehaviorGraph, BehaviorUpdate};
pub use geometry::{Geometry, GeometryCache};
pub use glam::{Mat4, Quat, Vec3};
pub use instanced::InstancesMut;
use instanced::Packed;
pub use mesh::{Material, Mesh, Texture, Vertex};
use object::Local;
pub use object::{Object, ObjectMut};
pub use pick::{InstanceHit, Raycaster};
use std::sync::atomic::{AtomicUsize, Ordering};
pub use transform_program::{TransformOp, TransformProgram};

static NEXT_SCENE: AtomicUsize = AtomicUsize::new(1);

/// A stable handle scoped to its owning scene. Nodes are append-only.
#[derive(Copy, Clone, Debug, Eq, PartialEq, Hash)]
pub struct NodeId {
    owner: usize,
    index: usize,
}

/// A material table slot. The default 255 selects the built-in shading.
#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub struct MaterialId(pub u8);

impl Default for MaterialId {
    fn default() -> Self {
        Self(255)
    }
}

/// One column-major transform and three sRGB bytes followed by a [MaterialId].
/// Transforms are local on creation and in [InstancesMut], world-space in [Batch].
#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq, bytemuck::Pod, bytemuck::Zeroable)]
pub struct Instance {
    pub matrix: [f32; 16],
    pub color: [u8; 4],
}

enum Draw {
    Group,
    Single(Shape),
    Packed(usize),
}

struct Shape {
    batch: usize,
    color: [u8; 4],
    // Only meaningful when the node is shown. Visibility changes repack slots.
    slot: usize,
}
impl Shape {
    fn instance(&self, world: Mat4) -> Instance {
        Instance {
            matrix: world.to_cols_array(),
            color: self.color,
        }
    }
    fn append(&mut self, batches: &mut [Batch], world: Mat4) {
        let instances = &mut batches[self.batch].instances;
        self.slot = instances.len();
        instances.push(self.instance(world));
    }
}

struct Node {
    name: String,
    parent: Option<usize>,
    first_child: Option<usize>,
    next_sibling: Option<usize>,
    local: Local,
    visible: bool,
    draw: Draw,
    world: Mat4,
    shown: bool,
    dirty: bool,
}

/// A group can have children with independent local poses and visibility.
/// All methods taking a handle require that it belongs to this scene.
pub struct Scene {
    id: usize,
    revision: u64,
    nodes: Vec<Node>,
    batches: Vec<Batch>,
    packed: Vec<Packed>,
    dirty: Vec<usize>,
    stack: Vec<usize>,
    repack: bool,
}

impl Default for Scene {
    fn default() -> Self {
        Self::new()
    }
}

impl Scene {
    pub fn new() -> Self {
        Self {
            id: NEXT_SCENE
                .fetch_update(Ordering::Relaxed, Ordering::Relaxed, |id| id.checked_add(1))
                .expect("scene IDs exhausted"),
            revision: 0,
            nodes: vec![],
            batches: vec![],
            packed: vec![],
            dirty: vec![],
            stack: vec![],
            repack: false,
        }
    }

    fn key(&self, index: usize) -> NodeId {
        NodeId {
            owner: self.id,
            index,
        }
    }

    fn index(&self, id: NodeId) -> usize {
        assert_eq!(id.owner, self.id, "node belongs to a different scene");
        id.index
    }

    /// Scene identity and mutation count. A renderer can skip all inspection of
    /// instance data if this pair matches its most recent successful upload.
    pub fn revision(&self) -> (usize, u64) {
        (self.id, self.revision)
    }

    fn batch_for(&mut self, geometry: Geometry) -> usize {
        if let Some(index) = self.batches.iter().position(|b| b.geometry == geometry) {
            return index;
        }
        self.batches.push(Batch::new(geometry, self.revision));
        self.batches.len() - 1
    }

    fn insert(
        &mut self,
        parent: Option<NodeId>,
        name: String,
        local: Local,
        visible: bool,
        shape: Option<(Geometry, [u8; 4])>,
    ) -> NodeId {
        let parent = parent.map(|p| self.index(p));
        let id = self.key(self.nodes.len());
        // A pending parent edit also visits children added before the next read.
        let mut world = local.matrix();
        let mut shown = visible;
        let next_sibling = parent.and_then(|i| {
            let p = &mut self.nodes[i];
            world = p.world * world;
            shown &= p.shown;
            p.first_child.replace(id.index)
        });
        self.revision += 1;
        let draw = shape.map_or(Draw::Group, |(geometry, color)| {
            let batch = self.batch_for(geometry);
            let mut shape = Shape {
                batch,
                color,
                slot: 0,
            };
            if shown {
                shape.append(&mut self.batches, world);
                self.batches[batch].invalidate(self.revision);
            }
            Draw::Single(shape)
        });
        self.nodes.push(Node {
            name,
            parent,
            first_child: None,
            next_sibling,
            local,
            visible,
            draw,
            world,
            shown,
            dirty: false,
        });
        id
    }

    /// Add an empty group. Use None for an object at the scene root.
    pub fn group(
        &mut self,
        parent: Option<NodeId>,
        name: impl Into<String>,
        local: Mat4,
    ) -> NodeId {
        self.insert(parent, name.into(), Local::Matrix(local), true, None)
    }

    /// Add a unit cube centered at the local origin. Scale its matrix to size it.
    pub fn cube(
        &mut self,
        parent: Option<NodeId>,
        name: impl Into<String>,
        local: Mat4,
        color: [u8; 3],
    ) -> NodeId {
        let [r, g, b] = color;
        self.insert(
            parent,
            name.into(),
            Local::Matrix(local),
            true,
            Some((Geometry::Box, [r, g, b, 255])),
        )
    }

    /// First node with this name in insertion order.
    pub fn find(&self, name: &str) -> Option<NodeId> {
        self.nodes
            .iter()
            .position(|n| n.name == name)
            .map(|i| self.key(i))
    }

    pub fn local(&self, id: NodeId) -> Mat4 {
        self.nodes[self.index(id)].local.matrix()
    }

    /// Return the current world matrix even if an ancestor is hidden.
    pub fn world_matrix(&mut self, id: NodeId) -> Mat4 {
        let i = self.index(id);
        self.refresh();
        self.nodes[i].world
    }

    /// Effective visibility after applying the visibility of all ancestors.
    pub fn is_visible(&mut self, id: NodeId) -> bool {
        let i = self.index(id);
        self.refresh();
        self.nodes[i].shown
    }

    pub fn set_local(&mut self, id: NodeId, matrix: Mat4) {
        let index = self.index(id);
        if self.nodes[index].local.matrix() != matrix {
            self.change_local(index, Local::Matrix(matrix));
        }
    }

    fn change_local(&mut self, index: usize, local: Local) {
        let node = &mut self.nodes[index];
        node.local = local;
        if !node.dirty {
            self.dirty.push(index);
            node.dirty = true;
        }
        self.revision += 1;
    }

    pub fn set_visible(&mut self, id: NodeId, visible: bool) {
        let index = self.index(id);
        if self.nodes[index].visible != visible {
            self.nodes[index].visible = visible;
            self.repack = true;
            self.revision += 1;
        }
    }

    // The queue contains only explicitly edited nodes. Parents have smaller
    // indices, so the earliest dirty ancestor updates each subtree just once.
    fn refresh(&mut self) {
        if self.repack {
            // Mark only the geometries whose visible membership changed.
            for i in 0..self.nodes.len() {
                let (earlier, later) = self.nodes.split_at_mut(i);
                let node = &mut later[0];
                let shown = node.visible && node.parent.is_none_or(|p| earlier[p].shown);
                if node.shown != shown {
                    node.shown = shown;
                    let batch = match &node.draw {
                        Draw::Group => continue,
                        Draw::Single(shape) => shape.batch,
                        Draw::Packed(index) => self.packed[*index].batch,
                    };
                    self.batches[batch].repack = true;
                }
            }
        }
        self.dirty.sort_unstable();
        for &root in &self.dirty {
            if !self.nodes[root].dirty {
                continue;
            }
            self.stack.push(root);
            while let Some(i) = self.stack.pop() {
                let (earlier, later) = self.nodes.split_at_mut(i);
                let node = &mut later[0];
                let local = node.local.matrix();
                node.world = node
                    .parent
                    .map_or(local, |parent| earlier[parent].world * local);
                node.dirty = false;
                if node.shown {
                    match &node.draw {
                        Draw::Group => {}
                        Draw::Single(shape) => {
                            let batch = &mut self.batches[shape.batch];
                            if !batch.repack {
                                batch.instances[shape.slot].matrix = node.world.to_cols_array();
                                batch.record(self.revision, shape.slot);
                            }
                        }
                        Draw::Packed(index) => {
                            self.packed[*index].transform(
                                &mut self.batches,
                                node.world,
                                self.revision,
                            );
                        }
                    }
                }
                let mut child = node.first_child;
                while let Some(index) = child {
                    self.stack.push(index);
                    child = later[index - i].next_sibling;
                }
            }
        }
        self.dirty.clear();
        if self.repack {
            self.rebuild_batches();
            self.repack = false;
        }
    }

    fn rebuild_batches(&mut self) {
        for set in &mut self.packed {
            set.detach(&mut self.batches);
        }
        for batch in &mut self.batches {
            if batch.repack {
                batch.instances.clear();
                batch.invalidate(self.revision);
            }
        }
        for node in &mut self.nodes {
            if !node.shown {
                continue;
            }
            match &mut node.draw {
                Draw::Group => {}
                Draw::Single(shape) => {
                    if self.batches[shape.batch].repack {
                        shape.append(&mut self.batches, node.world);
                    }
                }
                Draw::Packed(index) => {
                    let set = &mut self.packed[*index];
                    if self.batches[set.batch].repack {
                        set.append(&mut self.batches, node.world);
                    }
                }
            }
        }
        for batch in &mut self.batches {
            batch.repack = false;
        }
    }

    /// Visible shapes batched by geometry, in order of first insertion.
    /// Hiding the last instance of a shape keeps its batch with an empty vector.
    /// Static reads reuse the cache. Pose changes update affected subtrees only.
    pub fn batches(&mut self) -> &[Batch] {
        self.refresh();
        &self.batches
    }

    /// Visible boxes only, in insertion order. Use [Scene::batches] for all shapes.
    pub fn instances(&mut self) -> &[Instance] {
        self.batches()
            .iter()
            .find(|b| b.geometry == Geometry::Box)
            .map_or(&[], |batch| batch.instances.as_slice())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parent_edits_reach_grandchildren_but_not_siblings() {
        let mut scene = Scene::new();
        let parent = scene.group(None, "boat", Mat4::IDENTITY);
        let other = scene.cube(None, "dock", Mat4::IDENTITY, [55, 88, 22]);
        let mast = scene.group(Some(parent), "mast", Mat4::from_translation(Vec3::Y));
        let flag = scene.cube(
            Some(mast),
            "flag",
            Mat4::from_translation(Vec3::X),
            [255, 0, 0],
        );
        let original = scene.instances().to_vec();
        assert_eq!(scene.find("dock"), Some(other));
        scene.set_local(parent, Mat4::from_rotation_z(std::f32::consts::FRAC_PI_2));
        let batch = scene.instances();
        assert_eq!(batch[0], original[0]);
        let position = Mat4::from_cols_array(&batch[1].matrix).transform_point3(Vec3::ZERO);
        assert!(position.abs_diff_eq(Vec3::new(-1., 1., 0.), 1e-5));
        scene.set_visible(parent, false);
        assert_eq!(scene.instances(), &original[..1]);
        scene.set_visible(flag, false);
        scene.set_visible(parent, true);
        assert_eq!(scene.instances().len(), 1);
        scene.set_visible(flag, true);
        assert_eq!(scene.instances().len(), 2);
    }

    #[test]
    #[should_panic(expected = "different scene")]
    fn rejects_foreign_handles() {
        let mut first = Scene::new();
        let node = first.group(None, "root", Mat4::IDENTITY);
        Scene::new().set_visible(node, false);
    }

    #[test]
    fn batch_is_shareable() {
        fn check<T: Send + Sync>() {}
        check::<Vec<Instance>>();
        assert_eq!(size_of::<Instance>(), 68);
    }
}
