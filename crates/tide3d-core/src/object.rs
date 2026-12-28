//! High-level, local-space authoring helpers.
use crate::{Draw, Geometry, Mat4, MaterialId, NodeId, Quat, Scene, Vec3};
use glam::EulerRot;
use std::sync::Arc;

pub(super) fn rgb(hex: u32) -> [u8; 3] {
    let [_, r, g, b] = hex.to_be_bytes();
    [r, g, b]
}

#[derive(Copy, Clone, Debug, PartialEq)]
pub(super) struct Pose {
    position: Vec3,
    rotation: Quat,
    scale: Vec3,
}
impl Default for Pose {
    fn default() -> Self {
        Self {
            position: Vec3::ZERO,
            rotation: Quat::IDENTITY,
            scale: Vec3::ONE,
        }
    }
}

// The matrix API preserves arbitrary matrices, including imported transforms.
// Once edited as TRS, keep the components to avoid decomposing each frame.
#[derive(Copy, Clone)]
pub(super) enum Local {
    Matrix(Mat4),
    Parts(Pose),
}
impl Local {
    pub(super) fn matrix(self) -> Mat4 {
        match self {
            Self::Matrix(m) => m,
            Self::Parts(p) => {
                Mat4::from_scale_rotation_translation(p.scale, p.rotation, p.position)
            }
        }
    }
    fn pose(self) -> Pose {
        match self {
            Self::Parts(pose) => pose,
            Self::Matrix(m) => {
                assert!(
                    m.is_finite() && m.determinant() != 0.,
                    "rotation and scale edits require a nonsingular local transform"
                );
                let (scale, rotation, position) = m.to_scale_rotation_translation();
                Pose {
                    position,
                    scale,
                    rotation: rotation.normalize(),
                }
            }
        }
    }
    fn position(self) -> Vec3 {
        match self {
            Self::Parts(pose) => pose.position,
            Self::Matrix(m) => m.w_axis.truncate(),
        }
    }
}

/// Describe an object before adding it to a scene. Colors use 0xRRGGBB sRGB.
///
/// ```
/// use tide3d_core::{Object, Scene};
/// let mut scene = Scene::new();
/// let pivot = scene.add(Object::group());
/// let ball = scene.add_to(pivot, Object::sphere(0xff8822).at(2., 0., 0.));
/// scene.object(pivot).rotate_y(0.2);
/// scene.object(ball).set_scale(1., 2., 1.).set_color(0x33ddff);
/// assert_eq!(scene.batches()[0].instances.len(), 1);
/// ```
#[derive(Clone, Debug)]
pub struct Object {
    name: String,
    pose: Pose,
    visible: bool,
    shape: Option<(Geometry, [u8; 4])>,
    // Leaves need no allocation. Cloning a template shares its whole subtree
    // until the author adds children to a particular copy.
    children: Option<Arc<Vec<Object>>>,
}

impl Object {
    /// Transform and visibility shared by children.
    pub fn group() -> Self {
        Self {
            name: String::new(),
            pose: Pose::default(),
            visible: true,
            shape: None,
            children: None,
        }
    }
    pub fn new(geometry: Geometry, color: u32) -> Self {
        let [r, g, b] = rgb(color);
        Self {
            shape: Some((geometry, [r, g, b, 255])),
            ..Self::group()
        }
    }
    pub fn cube(color: u32) -> Self {
        Self::new(Geometry::Box, color)
    }
    pub fn sphere(color: u32) -> Self {
        Self::new(Geometry::Sphere, color)
    }
    pub fn cylinder(color: u32) -> Self {
        Self::new(Geometry::Cylinder, color)
    }
    pub fn cone(color: u32) -> Self {
        Self::new(Geometry::Cone, color)
    }
    pub fn torus(color: u32) -> Self {
        Self::new(Geometry::Torus, color)
    }
    pub fn plane(color: u32) -> Self {
        Self::new(Geometry::Plane, color)
    }

    /// Append a child in this object's local coordinate system.
    pub fn with_child(self, child: Object) -> Self {
        self.with_children([child])
    }

    /// Append a collection of children in order. Shapes can have children too.
    ///
    /// Clone the description to place it more than once. The descriptions
    /// share child data, but each call to [Scene::add] creates independent
    /// nodes that can be moved, hidden and recolored separately.
    ///
    /// ```
    /// use tide3d_core::{Object, Scene};
    /// let lamp = Object::group().with_children([
    ///     Object::cube(0x405060).scale(0.1, 2., 0.1),
    ///     Object::sphere(0xffdd99).named("bulb").at(0., 1., 0.),
    /// ]);
    /// let mut scene = Scene::new();
    /// let left = scene.add(lamp.clone().at(-2., 0., 0.));
    /// let right = scene.add(lamp.at(2., 0., 0.));
    /// let bulb = scene.find_in(right, "bulb").unwrap();
    /// scene.object(bulb).set_color(0x99ddff);
    /// scene.object(left).set_visible(false);
    /// assert!(scene.is_visible(bulb));
    /// ```
    pub fn with_children(mut self, children: impl IntoIterator<Item = Object>) -> Self {
        let mut children = children.into_iter().peekable();
        if children.peek().is_some() {
            Arc::make_mut(self.children.get_or_insert_default()).extend(children);
        }
        self
    }

    /// Select a material table slot for this shape. Groups ignore this call.
    pub fn material(mut self, id: MaterialId) -> Self {
        if let Some((_, color)) = &mut self.shape {
            color[3] = id.0;
        }
        self
    }
    pub fn named(mut self, name: impl Into<String>) -> Self {
        self.name = name.into();
        self
    }
    pub fn at(mut self, x: f32, y: f32, z: f32) -> Self {
        self.pose.position = Vec3::new(x, y, z);
        self
    }
    pub fn scale(mut self, x: f32, y: f32, z: f32) -> Self {
        self.pose.scale = Vec3::new(x, y, z);
        self
    }
    /// Set the initial local rotation. Angles are XYZ Euler radians.
    pub fn rotate(mut self, x: f32, y: f32, z: f32) -> Self {
        self.pose.rotation = Quat::from_euler(EulerRot::XYZ, x, y, z);
        self
    }
    pub fn visible(mut self, value: bool) -> Self {
        self.visible = value;
        self
    }
}

impl Scene {
    /// Append a description and its descendants, returning the root handle.
    pub fn add(&mut self, object: Object) -> NodeId {
        self.add_child(None, object)
    }
    /// Append a subtree with local transforms relative to its parent.
    /// Returns the handle of the new subtree's root.
    pub fn add_to(&mut self, parent: NodeId, object: Object) -> NodeId {
        self.add_child(Some(parent), object)
    }
    fn add_child(&mut self, parent: Option<NodeId>, object: Object) -> NodeId {
        let root = self.insert(
            parent,
            object.name,
            Local::Parts(object.pose),
            object.visible,
            object.shape,
        );
        let Some(children) = object.children else {
            return root;
        };
        // Depth-first insertion preserves sibling order in the render batches.
        // Keep one iterator per level, independent of the number of siblings.
        let mut pending = vec![(root, children.iter())];
        while let Some((parent, siblings)) = pending.last_mut() {
            let Some(child) = siblings.next() else {
                pending.pop();
                continue;
            };
            let id = self.insert(
                Some(*parent),
                child.name.clone(),
                Local::Parts(child.pose),
                child.visible,
                child.shape,
            );
            if let Some(children) = &child.children {
                pending.push((id, children.iter()));
            }
        }
        root
    }

    /// Find a named node within a mounted subtree, including its root.
    /// Searches depth first in authoring order, so separate instances of a
    /// description can use the same child names.
    pub fn find_in(&self, root: NodeId, name: &str) -> Option<NodeId> {
        let mut pending = vec![self.index(root)];
        while let Some(index) = pending.pop() {
            let node = &self.nodes[index];
            if node.name == name {
                return Some(self.key(index));
            }
            // The sibling list is newest first. The stack visits oldest first.
            let mut next = node.first_child;
            while let Some(child) = next {
                pending.push(child);
                next = self.nodes[child].next_sibling;
            }
        }
        None
    }
    /// Edit a local pose, color or visibility using a handle from this scene.
    pub fn object(&mut self, id: NodeId) -> ObjectMut<'_> {
        self.index(id);
        ObjectMut { scene: self, id }
    }
}

/// A short-lived edit of one object. Keep the [NodeId] for future frames.
pub struct ObjectMut<'a> {
    scene: &'a mut Scene,
    id: NodeId,
}
impl ObjectMut<'_> {
    fn local(&self) -> Local {
        self.scene.nodes[self.id.index].local
    }
    fn edit(&mut self, change: impl FnOnce(&mut Pose)) -> &mut Self {
        let old = self.local().pose();
        let mut pose = old;
        change(&mut pose);
        if pose != old {
            self.scene.change_local(self.id.index, Local::Parts(pose));
        }
        self
    }
    pub fn position(&self) -> Vec3 {
        self.local().position()
    }
    pub fn quaternion(&self) -> Quat {
        self.local().pose().rotation
    }
    pub fn scale(&self) -> Vec3 {
        self.local().pose().scale
    }
    pub fn visible(&self) -> bool {
        self.scene.nodes[self.id.index].visible
    }
    pub fn color(&self) -> Option<u32> {
        let [r, g, b, _] = self.appearance()?;
        Some(u32::from_be_bytes([0, r, g, b]))
    }
    pub fn material(&self) -> Option<MaterialId> {
        Some(MaterialId(self.appearance()?[3]))
    }
    fn appearance(&self) -> Option<[u8; 4]> {
        match &self.scene.nodes[self.id.index].draw {
            Draw::Single(shape) => Some(shape.color),
            _ => None,
        }
    }
    pub fn set_position(&mut self, x: f32, y: f32, z: f32) -> &mut Self {
        let position = Vec3::new(x, y, z);
        let mut local = self.local();
        if local.position() != position {
            match &mut local {
                Local::Matrix(m) => m.w_axis = position.extend(m.w_axis.w),
                Local::Parts(p) => p.position = position,
            }
            self.scene.change_local(self.id.index, local);
        }
        self
    }
    pub fn set_scale(&mut self, x: f32, y: f32, z: f32) -> &mut Self {
        self.edit(|p| p.scale = Vec3::new(x, y, z))
    }
    /// Set the local rotation using XYZ Euler radians.
    pub fn set_rotation(&mut self, x: f32, y: f32, z: f32) -> &mut Self {
        self.edit(|p| p.rotation = Quat::from_euler(EulerRot::XYZ, x, y, z))
    }
    fn turn(&mut self, delta: Quat) -> &mut Self {
        if delta == Quat::IDENTITY {
            return self;
        }
        self.edit(|p| p.rotation = (p.rotation * delta).normalize())
    }
    /// Rotate about the object's local X axis in radians.
    pub fn rotate_x(&mut self, angle: f32) -> &mut Self {
        self.turn(Quat::from_rotation_x(angle))
    }
    /// Rotate about the object's local Y axis in radians.
    pub fn rotate_y(&mut self, angle: f32) -> &mut Self {
        self.turn(Quat::from_rotation_y(angle))
    }
    /// Rotate about the object's local Z axis in radians.
    pub fn rotate_z(&mut self, angle: f32) -> &mut Self {
        self.turn(Quat::from_rotation_z(angle))
    }
    /// Change this shape's RGB while preserving its material.
    pub fn set_color(&mut self, hex: u32) -> &mut Self {
        self.edit_appearance(|color| color[..3].copy_from_slice(&rgb(hex)))
    }
    /// Select a material for one shape. Use InstancesMut for packed instances.
    pub fn set_material(&mut self, id: MaterialId) -> &mut Self {
        self.edit_appearance(|color| color[3] = id.0)
    }
    fn edit_appearance(&mut self, edit: impl FnOnce(&mut [u8; 4])) -> &mut Self {
        let node = &mut self.scene.nodes[self.id.index];
        if let Draw::Single(shape) = &mut node.draw {
            let previous = shape.color;
            edit(&mut shape.color);
            if shape.color != previous {
                self.scene.revision += 1;
                if node.shown {
                    let batch = &mut self.scene.batches[shape.batch];
                    batch.instances[shape.slot].color = shape.color;
                    batch.record(self.scene.revision, shape.slot);
                }
            }
        }
        self
    }
    pub fn set_visible(&mut self, value: bool) -> &mut Self {
        self.scene.set_visible(self.id, value);
        self
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::f32::consts::FRAC_PI_2;

    #[test]
    fn mounted_descriptions_share_data_but_not_scene_state() {
        let lamp = Object::group().with_children([
            Object::cube(0x010203)
                .named("pole")
                .at(0., 1., 0.)
                .with_child(
                    Object::sphere(0xffee99)
                        .named("bulb")
                        .material(MaterialId(7))
                        .at(0., 1., 0.),
                ),
            Object::cube(0xaabbcc).named("base"),
        ]);
        let copy = lamp.clone();
        assert!(Arc::ptr_eq(
            lamp.children.as_ref().unwrap(),
            copy.children.as_ref().unwrap()
        ));
        let mut scene = Scene::new();
        let pivot = scene.add(Object::group().at(10., 0., 0.));
        scene.object(pivot).set_rotation(0., 0., FRAC_PI_2);
        let first = scene.add_to(pivot, lamp.named("left").scale(1., 2., 1.));
        let second = scene.add(
            copy.at(5., 0., 0.)
                .with_child(Object::cone(0).named("shade")),
        );
        let a = scene.find_in(first, "bulb").unwrap();
        let b = scene.find_in(second, "bulb").unwrap();
        assert_ne!(a, b);
        assert_eq!(scene.find_in(first, "left"), Some(first));
        assert!(scene.find_in(first, "shade").is_none());
        assert!(scene.find_in(second, "shade").is_some());
        assert!(
            scene
                .world_matrix(a)
                .w_axis
                .truncate()
                .abs_diff_eq(Vec3::new(6., 0., 0.), 1e-5)
        );
        assert_eq!(
            scene.world_matrix(b).w_axis.truncate(),
            Vec3::new(5., 2., 0.)
        );
        scene.object(a).set_color(0x0000ff);
        assert_eq!(scene.object(a).material(), Some(MaterialId(7)));
        assert_eq!(scene.object(b).color(), Some(0xffee99));
        scene.object(first).set_visible(false);
        assert!(!scene.is_visible(a));
        assert!(scene.is_visible(b));
        assert_eq!(scene.instances().len(), 2);
        assert_eq!(scene.instances()[0].color, [1, 2, 3, 255]);
        assert_eq!(scene.instances()[1].color, [0xaa, 0xbb, 0xcc, 255]);
    }

    #[test]
    fn child_iterators_append_in_order_and_empty_descriptions_allocate_no_children() {
        let group = Object::group().with_children([]);
        assert!(group.children.is_none());
        assert!(Object::sphere(0).children.is_none());
        let mut scene = Scene::new();
        let root = scene.add(
            group
                .with_child(Object::group().with_child(Object::cube(1).named("item")))
                .with_children((2..=4).map(|i| Object::cube(i).named("item"))),
        );
        assert_eq!(scene.find_in(root, "item"), scene.find("item"));
        let colors: Vec<_> = scene.instances().iter().map(|i| i.color[2]).collect();
        assert_eq!(colors, [1, 2, 3, 4]);
    }

    #[test]
    fn shapes_share_batches_and_box_views_keep_insertion_order() {
        let mut scene = Scene::new();
        let ball = scene.add(Object::sphere(0x12abff).named("ball"));
        scene.add(Object::cube(0x123456));
        scene.add(Object::sphere(0xffff00));
        scene.cube(None, "legacy", Mat4::IDENTITY, [7, 8, 9]);
        scene.add(Object::cylinder(0));
        scene.add(Object::cone(0));
        scene.add(Object::torus(0));
        scene.add(Object::plane(0));
        let batches = scene.batches();
        assert_eq!(batches.len(), 6);
        assert_eq!(batches[0].geometry, Geometry::Sphere);
        assert_eq!(batches[0].instances[0].color, [0x12, 0xab, 0xff, 255]);
        assert_eq!(batches[0].instances[1].color, [255, 255, 0, 255]);
        let box_data = batches[1].instances.as_ptr();
        assert_eq!(scene.instances().as_ptr(), box_data);
        assert_eq!(scene.instances().len(), 2);
        assert_eq!(scene.instances()[0].color, [0x12, 0x34, 0x56, 255]);
        assert_eq!(scene.instances()[1].color, [7, 8, 9, 255]);
        assert_eq!(scene.find("ball"), Some(ball));
        assert_eq!(scene.object(ball).color(), Some(0x12abff));
    }

    #[test]
    fn mixed_dirty_subtrees_and_late_children_are_resolved_parent_first() {
        let mut scene = Scene::new();
        let root = scene.add(Object::group().at(10., 0., 0.));
        let branch = scene.add_to(root, Object::group());
        let child = scene.add_to(branch, Object::cone(0xff00ff));
        let sibling = scene.add_to(root, Object::cone(0x012345).at(0., 2., 0.));
        scene.object(child).set_position(0., 1., 0.);
        scene.object(branch).set_position(0., 0., 3.);
        scene.object(root).set_rotation(0., 0., FRAC_PI_2);
        let late = scene.add_to(branch, Object::cone(0xffffff).at(2., 0., 0.));
        for (index, (id, expected)) in [
            (child, Vec3::new(9., 0., 3.)),
            (sibling, Vec3::new(8., 0., 0.)),
            (late, Vec3::new(10., 2., 3.)),
        ]
        .into_iter()
        .enumerate()
        {
            let matrix = scene.world_matrix(id);
            assert!(matrix.w_axis.truncate().abs_diff_eq(expected, 1e-5));
            assert_eq!(
                scene.batches()[0].instances[index].matrix,
                matrix.to_cols_array()
            );
        }
        let pointer = scene.batches()[0].instances.as_ptr();
        scene.object(branch).rotate_y(0.1);
        assert_eq!(scene.batches()[0].instances.as_ptr(), pointer);
        assert!(scene.instances().is_empty());
    }

    #[test]
    fn visibility_repacks_slots_and_retains_edits_under_hidden_ancestors() {
        let mut scene = Scene::new();
        let root = scene.add(Object::group());
        let first = scene.add_to(root, Object::cube(0));
        let last = scene.add(Object::cube(0x010203));
        scene
            .object(root)
            .set_visible(false)
            .set_position(1., 0., 0.);
        let middle = scene.add_to(root, Object::sphere(0xffee11));
        scene
            .object(first)
            .set_color(0x050607)
            .set_position(2., 0., 0.);
        assert!(scene.batches()[1].instances.is_empty());
        assert_eq!(scene.world_matrix(first).w_axis.x, 3.);
        scene
            .object(last)
            .set_color(0xff0000)
            .set_position(9., 0., 0.);
        assert_eq!(scene.instances().len(), 1);
        assert_eq!(scene.instances()[0].color, [255, 0, 0, 255]);
        assert_eq!(scene.instances()[0].matrix[12], 9.);
        scene.object(middle).set_position(3., 0., 0.);
        scene.set_visible(root, true);
        let batch = scene.instances();
        assert_eq!(batch.len(), 2);
        assert_eq!(batch[0].color, [5, 6, 7, 255]);
        assert_eq!(batch[1].color, [255, 0, 0, 255]);
        assert_eq!(scene.batches()[1].instances[0].matrix[12], 4.);
    }

    #[test]
    fn revision_distinguishes_scene_instances_and_skips_noops() {
        let mut scene = Scene::new();
        assert_ne!(scene.revision(), Scene::new().revision());
        let initial = scene.revision();
        let object = scene.add(Object::cube(0xabcdef));
        let after_add = scene.revision();
        assert_ne!(after_add, initial);
        scene
            .object(object)
            .set_position(0., 0., 0.)
            .set_rotation(0., 0., 0.)
            .set_scale(1., 1., 1.)
            .set_color(0xabcdef)
            .set_visible(true)
            .rotate_y(0.);
        scene.set_local(object, Mat4::IDENTITY);
        scene.batches();
        scene.world_matrix(object);
        assert_eq!(scene.revision(), after_add);
        scene.object(object).rotate_y(0.1).set_color(9);
        scene.set_visible(object, false);
        scene.set_local(object, Mat4::IDENTITY);
        scene.group(None, "legacy", Mat4::IDENTITY);
        assert_eq!(scene.revision().1, after_add.1 + 5);
    }

    #[test]
    fn batch_revision_tracks_affected_geometry_only() {
        let mut scene = Scene::new();
        let group = scene.add(Object::group());
        let cube = scene.add_to(group, Object::cube(0x015001));
        let ball = scene.add(Object::sphere(0xffff00));
        let versions = |s: &mut Scene| {
            let b = s.batches();
            (b[0].revision(), b[1].revision())
        };
        let first = versions(&mut scene);
        scene.object(group).rotate_z(0.1);
        let second = versions(&mut scene);
        assert!(first.0 < second.0);
        assert_eq!(first.1, second.1);
        scene.object(cube).set_color(0x115577);
        let third = versions(&mut scene);
        assert!(second.0 < third.0);
        assert_eq!(second.1, third.1);
        scene.object(group).set_visible(false);
        let hidden = versions(&mut scene);
        assert!(third.0 < hidden.0);
        assert_eq!(third.1, hidden.1);
        scene.object(cube).set_color(0xff0000).rotate_x(0.2);
        assert_eq!(hidden, versions(&mut scene));
        scene.object(group).set_visible(true);
        scene.object(ball).set_color(0x336699);
        let shown = versions(&mut scene);
        assert!(hidden.0 < shown.0 && hidden.1 < shown.1);
        assert_eq!(scene.instances()[0].color, [255, 0, 0, 255]);
        assert_eq!(scene.batches()[1].instances[0].color, [51, 102, 153, 255]);
        scene.add(Object::sphere(0));
        let appended = versions(&mut scene);
        assert_eq!(shown.0, appended.0);
        assert!(shown.1 < appended.1);
        scene.object(cube).set_visible(false);
        scene.object(ball).rotate_y(0.3);
        let combined = versions(&mut scene);
        assert!(combined.0 > appended.0 && combined.1 > appended.1);
    }

    #[test]
    fn xyz_euler_and_quaternion_edits_keep_the_original_scale() {
        let mut scene = Scene::new();
        let id = scene.add(
            Object::torus(0)
                .scale(1., 2., 3.)
                .rotate(0.3, 1.1, -0.6)
                .at(4., 5., 6.),
        );
        let expected = Mat4::from_translation(Vec3::new(4., 5., 6.))
            * Mat4::from_rotation_x(0.3)
            * Mat4::from_rotation_y(1.1)
            * Mat4::from_rotation_z(-0.6)
            * Mat4::from_scale(Vec3::new(1., 2., 3.));
        assert!(scene.local(id).abs_diff_eq(expected, 1e-6));
        for _ in 0..10_000 {
            scene
                .object(id)
                .rotate_x(0.001)
                .rotate_y(-0.003)
                .rotate_z(0.002);
        }
        assert_eq!(scene.object(id).scale(), Vec3::new(1., 2., 3.));
        assert!(scene.object(id).quaternion().is_normalized());
        assert_eq!(scene.object(id).position(), Vec3::new(4., 5., 6.));
        scene.set_local(id, Mat4::from_scale(Vec3::splat(4.)));
        scene.object(id).rotate_y(FRAC_PI_2);
        assert!(
            scene
                .world_matrix(id)
                .transform_vector3(Vec3::X)
                .abs_diff_eq(-Vec3::Z * 4., 1e-5)
        );
    }

    #[test]
    #[should_panic(expected = "different scene")]
    fn editor_rejects_foreign_handles() {
        let id = Scene::new().add(Object::cube(0xffffff));
        Scene::new().object(id).rotate_y(1.);
    }
}
