//! Parent-first scene graph. No GPU, browser, event loop or JS runtime.
#![forbid(unsafe_code)]
mod mesh;
mod three;
pub use glam::{Mat4, Quat, Vec3};
pub use mesh::{Material, Mesh, Texture, Vertex};
use std::sync::atomic::{AtomicUsize, Ordering};

static NEXT_SCENE: AtomicUsize = AtomicUsize::new(1);

/// A stable handle scoped to its owning scene. Nodes are append-only.
#[derive(Copy, Clone, Debug, Eq, PartialEq, Hash)]
pub struct NodeId {
    owner: usize,
    index: usize,
}

/// One world-space unit cube. RGB values are sRGB bytes. Alpha is always 255.
#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq, bytemuck::Pod, bytemuck::Zeroable)]
pub struct Instance {
    pub matrix: [f32; 16],
    pub color: [u8; 4],
}

struct Node {
    name: String,
    parent: Option<usize>,
    local: Mat4,
    visible: bool,
    color: Option<[u8; 3]>,
    world: Mat4,
    shown: bool,
    dirty: bool,
}

/// A group can have children with independent local poses and visibility.
/// All methods taking a handle require that it belongs to this scene.
pub struct Scene {
    id: usize,
    nodes: Vec<Node>,
    batch: Vec<Instance>,
    dirty: bool,
}

impl Default for Scene {
    fn default() -> Self {
        Self::new()
    }
}

impl Scene {
    pub fn new() -> Self {
        Self {
            id: NEXT_SCENE.fetch_add(1, Ordering::Relaxed),
            nodes: vec![],
            batch: vec![],
            dirty: false,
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

    /// Add an empty group. Use None for an object at the scene root.
    pub fn group(
        &mut self,
        parent: Option<NodeId>,
        name: impl Into<String>,
        local: Mat4,
    ) -> NodeId {
        let parent = parent.map(|p| self.index(p));
        let id = self.key(self.nodes.len());
        self.nodes.push(Node {
            name: name.into(),
            parent,
            local,
            visible: true,
            color: None,
            world: Mat4::IDENTITY,
            shown: false,
            dirty: true,
        });
        self.dirty = true;
        id
    }

    /// Add a unit cube centered at the local origin. Scale its matrix to size it.
    pub fn cube(
        &mut self,
        parent: Option<NodeId>,
        name: impl Into<String>,
        local: Mat4,
        color: [u8; 3],
    ) -> NodeId {
        let id = self.group(parent, name, local);
        self.nodes[id.index].color = Some(color);
        id
    }

    /// First node with this name in insertion order.
    pub fn find(&self, name: &str) -> Option<NodeId> {
        self.nodes
            .iter()
            .position(|n| n.name == name)
            .map(|i| self.key(i))
    }

    pub fn local(&self, id: NodeId) -> Mat4 {
        self.nodes[self.index(id)].local
    }

    pub fn set_local(&mut self, id: NodeId, matrix: Mat4) {
        let index = self.index(id);
        let node = &mut self.nodes[index];
        if node.local != matrix {
            node.local = matrix;
            node.dirty = true;
            self.dirty = true;
        }
    }

    pub fn set_visible(&mut self, id: NodeId, visible: bool) {
        let index = self.index(id);
        let node = &mut self.nodes[index];
        if node.visible != visible {
            node.visible = visible;
            node.dirty = true;
            self.dirty = true;
        }
    }

    /// Reuse the last batch if the scene has not changed. Parents always precede
    /// children, so each changed subtree is evaluated in one forward pass.
    pub fn instances(&mut self) -> &[Instance] {
        if !self.dirty {
            return &self.batch;
        }
        self.batch.clear();
        for i in 0..self.nodes.len() {
            let (earlier, rest) = self.nodes.split_at_mut(i);
            let node = &mut rest[0];
            let parent = node.parent.map(|p| &earlier[p]);
            node.dirty |= parent.is_some_and(|p| p.dirty);
            if node.dirty {
                node.world = parent.map_or(node.local, |p| p.world * node.local);
                node.shown = node.visible && parent.is_none_or(|p| p.shown);
            }
            if node.shown
                && let Some([r, g, b]) = node.color
            {
                self.batch.push(Instance {
                    matrix: node.world.to_cols_array(),
                    color: [r, g, b, 255],
                });
            }
        }
        for n in &mut self.nodes {
            n.dirty = false;
        }
        self.dirty = false;
        &self.batch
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
