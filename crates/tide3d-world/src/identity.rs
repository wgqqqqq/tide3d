//! Independent links from a live entity to an application identity and a scene
//! object. The ECS owns forward relations. The world holds reverse indices.
use crate::{Entity, World};
use std::{borrow::Borrow, sync::Arc};
use tide3d_core::NodeId;

pub(crate) fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.trim() == id && id.len() <= 256 && !id.chars().any(char::is_control)
}

/// Application identity. Does not encode a live ECS handle, simulation slot
/// or scene node. Separate worlds may resolve the same key independently.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct PersistentId(Arc<str>);

impl PersistentId {
    pub fn new(id: &str) -> Result<Self, &'static str> {
        valid_id(id)
            .then(|| Self(id.into()))
            .ok_or("Invalid persistent ID")
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl Borrow<str> for PersistentId {
    fn borrow(&self) -> &str {
        self.as_str()
    }
}

// Keep the component private so a generic ECS insert cannot desynchronise
// lookups. The reverse index always stores the complete live handle.
struct Name(PersistentId);

impl World {
    /// The association survives view removal. Only despawning releases the ID.
    pub fn bind_identity(&mut self, entity: Entity, key: &str) -> bool {
        if let Some(previous) = self.identity(entity) {
            return previous == key;
        }
        let Ok(id) = PersistentId::new(key) else {
            return false;
        };
        if self.identities.contains_key(key) || !self.insert(entity, Name(id.clone())) {
            return false;
        }
        self.identities.insert(id, entity);
        true
    }

    pub fn identity(&self, entity: Entity) -> Option<&str> {
        Some(self.get::<Name>(entity)?.0.as_str())
    }

    pub fn entity_for_identity(&self, key: &str) -> Option<Entity> {
        self.identities.get(key).copied()
    }

    pub(super) fn unbind_identity(&mut self, entity: Entity) {
        if let Some(Name(id)) = self.remove::<Name>(entity) {
            self.identities.remove(&id);
        }
    }
}

/// Largest positive ID supported by the Float32 scene protocol.
pub const MAX_OBJECT_ID: u32 = (1 << 24) - 1;

/// One scene namespace per world. Native graphs retain their scene-scoped
/// NodeId. A hosted scene uses the same positive number as the SDK and wire.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum ObjectId {
    Native(NodeId),
    Runtime(u32),
}

impl From<NodeId> for ObjectId {
    fn from(id: NodeId) -> Self {
        Self::Native(id)
    }
}

impl From<u32> for ObjectId {
    fn from(id: u32) -> Self {
        Self::Runtime(id)
    }
}

// The private component prevents an ordinary ECS insert/remove from changing
// the association without maintaining the inverse. It holds no scene assets.
struct Binding(ObjectId);

impl World {
    /// Bind once, independent of visibility, parentage and rendering. Repeating
    /// the same pair succeeds. Unbind before assigning either end to another.
    /// Invalid numbers and stale or foreign entity handles return false.
    pub fn bind_object(&mut self, entity: Entity, object: impl Into<ObjectId>) -> bool {
        let object = object.into();
        if matches!(object, ObjectId::Runtime(id) if !(1..=MAX_OBJECT_ID).contains(&id)) {
            return false;
        }
        if let Some(previous) = self.object_id(entity) {
            return previous == object;
        }
        if self.objects.contains_key(&object) || !self.insert(entity, Binding(object)) {
            return false;
        }
        self.objects.insert(object, entity);
        true
    }

    /// The active object link, checked against the full entity generation.
    pub fn object_id(&self, entity: Entity) -> Option<ObjectId> {
        Some(self.get::<Binding>(entity)?.0)
    }

    /// Returns the live entity whose current object matches this scene key.
    pub fn entity_for_object(&self, object: impl Into<ObjectId>) -> Option<Entity> {
        self.objects.get(&object.into()).copied()
    }

    /// Detach without destroying either end. Despawning also removes the link.
    pub fn unbind_object(&mut self, entity: Entity) -> Option<ObjectId> {
        let object = self.remove::<Binding>(entity)?.0;
        self.objects.remove(&object);
        Some(object)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Shape, Vec3};
    use tide3d_core::{Mat4, Scene};

    #[test]
    fn conflicts_never_replace_an_owner_and_despawn_retires_both_ends() {
        let mut world = World::new([-1.; 2], [1.; 2]);
        let a = world.spawn(Vec3::ZERO, Shape::Actor);
        let b = world.spawn(Vec3::ZERO, Shape::Actor);
        let foreign = World::new([-1.; 2], [1.; 2]).spawn(Vec3::ZERO, Shape::Actor);
        assert!(!world.bind_object(a, 0));
        assert!(!world.bind_object(a, MAX_OBJECT_ID + 1));
        assert!(!world.bind_object(foreign, 1));
        assert!(world.bind_object(a, 1));
        assert!(world.bind_object(a, 1));
        assert!(!world.bind_object(a, 2));
        assert!(!world.bind_object(b, 1));
        assert!(world.bind_object(b, MAX_OBJECT_ID));
        assert_eq!(world.unbind_object(foreign), None);
        assert_eq!(world.entity_for_object(1), Some(a));
        assert!(world.despawn(a));
        assert_eq!(world.entity_for_object(1), None);
        let next = world.spawn(Vec3::ZERO, Shape::Actor);
        assert_eq!(a.index, next.index);
        assert_ne!(a, next);
        assert!(!world.bind_object(a, 2));
        assert!(world.bind_object(next, 1));
        assert_eq!(world.unbind_object(a), None);
        assert_eq!(world.object_id(a), None);
        assert_eq!(world.object_id(b), Some(ObjectId::Runtime(MAX_OBJECT_ID)));
        assert_eq!(world.entity_for_object(1), Some(next));
        assert_eq!(world.unbind_object(next), Some(ObjectId::Runtime(1)));
        assert_eq!(world.entity_for_object(1), None);
        assert!(world.bind_object(next, 2));
    }

    #[test]
    fn persistent_name_survives_scene_rebinding_but_not_recycled_handles() {
        let mut world = World::new([-1.; 2], [1.; 2]);
        let a = world.spawn(Vec3::ZERO, Shape::Actor);
        let b = world.spawn(Vec3::ZERO, Shape::Actor);
        let foreign = World::new([-1.; 2], [1.; 2]).spawn(Vec3::ZERO, Shape::Actor);
        for bad in ["", "  a", "b\n", &"a".repeat(257)] {
            assert!(!world.bind_identity(a, bad));
        }
        assert!(!world.bind_identity(foreign, "robot"));
        assert!(world.bind_identity(a, "robot"));
        assert!(world.bind_identity(a, "robot"));
        assert!(!world.bind_identity(a, "other"));
        assert!(!world.bind_identity(b, "robot"));
        assert!(world.bind_object(a, 5));
        world.unbind_object(a);
        assert!(world.bind_object(b, 5));
        assert_eq!(world.entity_for_identity("robot"), Some(a));
        assert!(world.despawn(a));
        let recycled = world.spawn(Vec3::ZERO, Shape::Actor);
        assert_eq!(a.index, recycled.index);
        assert_eq!(world.identity(recycled), None);
        assert_eq!(world.entity_for_identity("robot"), None);
        assert!(world.bind_identity(recycled, "robot"));
        assert_eq!(world.entity_for_identity("robot"), Some(recycled));
        assert_eq!(world.identity(a), None);
        assert!(!world.bind_identity(a, "stale"));
    }

    #[test]
    fn native_keys_preserve_scene_ownership_and_survive_visibility_changes() {
        let mut world = World::new([-1.; 2], [1.; 2]);
        let mut scene = Scene::new();
        let a = scene.group(None, "root", Mat4::IDENTITY);
        let b = Scene::new().group(None, "root", Mat4::IDENTITY);
        let actor = world.spawn(Vec3::ZERO, Shape::Actor);
        assert!(world.bind_object(actor, a));
        scene.set_visible(a, false);
        assert_eq!(world.object_id(actor), Some(ObjectId::Native(a)));
        assert_eq!(world.entity_for_object(a), Some(actor));
        assert_eq!(world.entity_for_object(b), None);
        assert_eq!(world.entity_for_object(1), None);
    }
}
