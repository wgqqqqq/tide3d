//! A deterministic XZ playfield. System time, rendering, and input stay in the host.
//!
//! A fast actor crossing a pickup still receives an entry event.
//!
//! ```
//! use tide3d_world::{Shape, Vec3, World};
//!
//! let mut world = World::new([-4., -4.], [4., 4.]);
//! let boat = world.spawn(-Vec3::Z, Shape::Actor);
//! let buoy = world.spawn(Vec3::ZERO, Shape::Trigger { radius: 0.4 });
//! let motion = world.move_by(boat, Vec3::Z * 2.).unwrap();
//! assert_eq!(motion.position, Vec3::Z);
//! assert_eq!(motion.entered, &[buoy]);
//! assert!(world.despawn(buoy));
//! assert!(world.position(buoy).is_none());
//! ```
#![forbid(unsafe_code)]
pub mod delivery;
pub mod economy;
mod ecs;
pub mod flow;
mod identity;
mod jobs;
pub mod logistics;
pub mod network;
mod partition;
pub mod path;
pub mod settlement;
mod spatial;
pub mod supply;
pub mod trade;
pub mod traffic;
pub mod workforce;
pub use ecs::Component;
pub use identity::{MAX_OBJECT_ID, ObjectId, PersistentId};
pub use jobs::{Jobs, Schedule, Tick};
pub use partition::{Cell, CellDetail, CellView, PartitionIndex, WorldPartition};
use std::sync::atomic::{AtomicUsize, Ordering};
pub use tide3d_core::Vec3;

/// The controller uses 60 simulation steps per second on every host.
pub const HZ: f32 = 60.;

/// Convert a host interval into fixed steps. Drop excess time after six steps
/// to avoid teleporting actors when a suspended application becomes active.
#[derive(Default)]
pub struct FixedClock {
    pending: f64,
}

impl FixedClock {
    pub fn ticks(&mut self, seconds: f32) -> u32 {
        if !seconds.is_finite() || seconds <= 0. {
            return 0;
        }
        self.pending += (f64::from(seconds) * f64::from(HZ)).min(6.);
        // A 50 Hz host, for example, sends 0.02_f32 just below 20 ms.
        // Retain the rounding error after accepting a near-boundary tick.
        let count = (self.pending + 1e-4).floor() as u32;
        self.pending -= f64::from(count);
        count
    }

    pub fn reset(&mut self) {
        self.pending = 0.;
    }
}

static NEXT_WORLD: AtomicUsize = AtomicUsize::new(1);

/// Only valid in the originating world, until the entity is removed.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct Entity {
    owner: usize,
    index: usize,
    generation: u32,
}

/// Actors are kinematic points. Obstacle and trigger radii already include
/// whatever clearance the actor needs. Height is retained but never tested.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Shape {
    Actor,
    Obstacle { x_radius: f32, z_radius: f32 },
    Trigger { radius: f32 },
}

#[derive(Clone, Copy)]
struct Body {
    position: Vec3,
    shape: Shape,
}

struct Slot {
    generation: u32,
    body: Option<Body>,
}

/// A controller step. Enter events are in slot order and borrow a reusable
/// buffer. Copy any handles you need before mutating the world again.
pub struct Motion<'a> {
    pub position: Vec3,
    pub blocked_by: Option<Entity>,
    pub entered: &'a [Entity],
}

/// A bounded playfield. Moving an actor scans the live and free slots once.
/// Slot storage is retained for subsequent spawns.
pub struct World {
    id: usize,
    slots: Vec<Slot>,
    free: Vec<usize>,
    components: ecs::Components,
    objects: std::collections::HashMap<ObjectId, Entity>,
    identities: std::collections::HashMap<PersistentId, Entity>,
    entered: Vec<Entity>,
    neighbors: Vec<Entity>,
    grid: Option<spatial::Grid>,
    min: [f32; 2],
    max: [f32; 2],
}

impl World {
    /// Inclusive [x,z] bounds. An invalid extent is a programming error.
    pub fn new(min: [f32; 2], max: [f32; 2]) -> Self {
        for i in 0..2 {
            assert!(min[i].is_finite() && max[i].is_finite() && min[i] <= max[i]);
        }
        Self {
            id: NEXT_WORLD
                .fetch_update(Ordering::Relaxed, Ordering::Relaxed, |n| n.checked_add(1))
                .expect("world id space exhausted"),
            slots: Vec::new(),
            free: Vec::new(),
            components: ecs::Components::default(),
            objects: std::collections::HashMap::new(),
            identities: std::collections::HashMap::new(),
            entered: Vec::new(),
            neighbors: Vec::new(),
            grid: None,
            min,
            max,
        }
    }

    fn bounded(&self, p: Vec3) -> Vec3 {
        Vec3::new(
            p.x.clamp(self.min[0], self.max[0]),
            p.y,
            p.z.clamp(self.min[1], self.max[1]),
        )
    }

    /// Radii must be positive and finite. Actors start within the bounds.
    /// Spawn actors outside solid obstacles, allowing for their clearance.
    pub fn spawn(&mut self, position: Vec3, shape: Shape) -> Entity {
        assert!(position.is_finite());
        let valid = |r: f32| r.is_finite() && r > 0.;
        match shape {
            Shape::Actor => assert_eq!(self.bounded(position), position),
            Shape::Obstacle { x_radius, z_radius } => assert!(valid(x_radius) && valid(z_radius)),
            Shape::Trigger { radius } => assert!(valid(radius)),
        }
        let body = Some(Body { position, shape });
        let index = if let Some(index) = self.free.pop() {
            self.slots[index].body = body;
            index
        } else {
            self.slots.push(Slot {
                generation: 0,
                body,
            });
            self.slots.len() - 1
        };
        if let Some(grid) = &mut self.grid {
            grid.insert(index, position);
        }
        Entity {
            owner: self.id,
            index,
            generation: self.slots[index].generation,
        }
    }

    fn body(&self, entity: Entity) -> Option<&Body> {
        let slot = self.slots.get(entity.index)?;
        if entity.owner != self.id || entity.generation != slot.generation {
            return None;
        }
        slot.body.as_ref()
    }

    pub fn position(&self, entity: Entity) -> Option<Vec3> {
        self.body(entity).map(|body| body.position)
    }

    /// Returns false for stale or foreign handles.
    pub fn despawn(&mut self, entity: Entity) -> bool {
        let Some(position) = self.position(entity) else {
            return false;
        };
        if !self.objects.is_empty() {
            self.unbind_object(entity);
        }
        if !self.identities.is_empty() {
            self.unbind_identity(entity);
        }
        self.components.despawn(entity);
        if let Some(grid) = &mut self.grid {
            grid.remove(entity.index, position);
        }
        let slot = &mut self.slots[entity.index];
        slot.body = None;
        // Retire a slot at the limit instead of resurrecting its first handle.
        if let Some(next) = slot.generation.checked_add(1) {
            slot.generation = next;
            self.free.push(entity.index);
        }
        true
    }

    /// Relocate an actor without firing trigger events, for spawn/reset or a
    /// scripted snap. This bypasses obstacles and respects the world bounds.
    pub fn teleport(&mut self, actor: Entity, position: Vec3) -> bool {
        if !position.is_finite() || self.body(actor).is_none_or(|b| b.shape != Shape::Actor) {
            return false;
        }
        let target = self.bounded(position);
        self.place_actor(actor, target);
        true
    }

    fn place_actor(&mut self, actor: Entity, target: Vec3) {
        let body = self.slots[actor.index].body.as_mut().unwrap();
        if let Some(grid) = &mut self.grid {
            grid.relocate(actor.index, body.position, target);
        }
        body.position = target;
    }

    /// Move an actor one tick at a world-space velocity in units per second.
    pub fn step(&mut self, actor: Entity, velocity: Vec3) -> Option<Motion<'_>> {
        self.move_by(actor, velocity / HZ)
    }

    /// Move by a world-space displacement. The entire segment is tested, so a
    /// fast actor cannot skip a pickup. A blocked move emits no trigger events.
    pub fn move_by(&mut self, actor: Entity, displacement: Vec3) -> Option<Motion<'_>> {
        let body = *self.body(actor)?;
        if body.shape != Shape::Actor || !displacement.is_finite() {
            return None;
        }
        let from = body.position;
        let delta = Vec3::new(displacement.x, 0., displacement.z);
        let mut to = self.bounded(from + delta);
        let mut blocked_by = None;
        self.entered.clear();
        for (index, slot) in self.slots.iter().enumerate() {
            let Some(zone) = slot.body else { continue };
            let entity = Entity {
                owner: self.id,
                index,
                generation: slot.generation,
            };
            match zone.shape {
                Shape::Actor => {}
                Shape::Obstacle { x_radius, z_radius } => {
                    if contact(from, to, zone.position, x_radius, z_radius) != Contact::None {
                        self.entered.clear();
                        blocked_by = Some(entity);
                        to = from;
                        break;
                    }
                }
                Shape::Trigger { radius } => {
                    if contact(from, to, zone.position, radius, radius) == Contact::Enter {
                        self.entered.push(entity);
                    }
                }
            }
        }
        self.place_actor(actor, to);
        Some(Motion {
            position: to,
            blocked_by,
            entered: &self.entered,
        })
    }
}

#[derive(PartialEq)]
enum Contact {
    None,
    Inside,
    Enter,
}

// Scale to a unit disk, then find the closest point on the movement segment.
// f64 intermediates avoid overflow for valid but widely separated f32 inputs.
fn contact(from: Vec3, to: Vec3, center: Vec3, rx: f32, rz: f32) -> Contact {
    let relative = |a: f32, b: f32, r: f32| (f64::from(a) - f64::from(b)) / f64::from(r);
    let x = relative(from.x, center.x, rx);
    let z = relative(from.z, center.z, rz);
    if x * x + z * z < 1. {
        return Contact::Inside;
    }
    let dx = relative(to.x, from.x, rx);
    let dz = relative(to.z, from.z, rz);
    let length_squared = dx * dx + dz * dz;
    if length_squared == 0. {
        return Contact::None;
    }
    let t = (-(x * dx + z * dz) / length_squared).clamp(0., 1.);
    if (x + t * dx).powi(2) + (z + t * dz).powi(2) < 1. {
        Contact::Enter
    } else {
        Contact::None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn world() -> World {
        World::new([-5., -5.], [5., 5.])
    }

    #[test]
    fn recycled_ids_are_scoped_and_never_alias() {
        let mut a = world();
        let mut b = world();
        let old = a.spawn(Vec3::ZERO, Shape::Actor);
        let foreign = b.spawn(Vec3::ZERO, Shape::Actor);
        assert!(a.position(foreign).is_none());
        assert!(!a.despawn(foreign));
        assert!(a.despawn(old));
        let current = a.spawn(Vec3::X, Shape::Actor);
        assert_eq!(current.index, old.index);
        for invalid in [old, foreign] {
            assert!(a.position(invalid).is_none());
            assert!(a.step(invalid, Vec3::Z).is_none());
            assert!(!a.teleport(invalid, Vec3::ZERO));
            assert!(!a.despawn(invalid));
        }
        assert_eq!(a.position(current), Some(Vec3::X));
    }

    #[test]
    fn exhausted_generation_retires_the_slot() {
        let mut w = world();
        let mut actor = w.spawn(Vec3::ZERO, Shape::Actor);
        w.slots[actor.index].generation = u32::MAX;
        actor.generation = u32::MAX;
        assert!(w.despawn(actor));
        let next = w.spawn(Vec3::X, Shape::Actor);
        assert_ne!(actor.index, next.index);
        assert!(w.position(actor).is_none());
    }

    #[test]
    fn blocked_sweep_cancels_all_events_and_preserves_height() {
        let mut w = world();
        let actor = w.spawn(Vec3::new(-3., 1., 0.), Shape::Actor);
        let gate = w.spawn(-Vec3::X, Shape::Trigger { radius: 0.1 });
        let wall = w.spawn(
            Vec3::X,
            Shape::Obstacle {
                x_radius: 0.17,
                z_radius: 0.5,
            },
        );
        let v = Vec3::new(600., 30., 0.);
        let m = w.step(actor, v).unwrap();
        assert_eq!(m.blocked_by, Some(wall));
        assert_eq!(m.position, Vec3::new(-3., 1., 0.));
        assert!(m.entered.is_empty());
        assert!(w.despawn(wall));
        let m = w.step(actor, v).unwrap();
        assert_eq!(m.position, Vec3::new(5., 1., 0.));
        assert_eq!(m.entered, &[gate]);
    }

    #[test]
    fn trigger_requires_exit_before_reentering() {
        let mut w = world();
        let actor = w.spawn(Vec3::new(-1.5, 0., 0.), Shape::Actor);
        let zone = w.spawn(Vec3::ZERO, Shape::Trigger { radius: 1. });
        assert!(w.step(zone, Vec3::X).is_none());
        assert!(w.step(actor, Vec3::NAN).is_none());
        let v = Vec3::X * 60.;
        assert_eq!(w.step(actor, v).unwrap().entered, &[zone]);
        assert!(w.step(actor, v).unwrap().entered.is_empty());
        assert!(w.step(actor, v).unwrap().entered.is_empty());
        assert_eq!(w.step(actor, -v).unwrap().entered, &[zone]);
    }

    #[test]
    fn grazing_contacts_and_teleports_do_not_trigger() {
        let mut w = world();
        let actor = w.spawn(Vec3::new(-2., 0., 1.), Shape::Actor);
        let first = w.spawn(Vec3::ZERO, Shape::Trigger { radius: 1. });
        let second = w.spawn(-Vec3::X, Shape::Trigger { radius: 0.5 });
        assert!(w.move_by(actor, Vec3::X * 4.).unwrap().entered.is_empty());
        assert!(w.teleport(actor, Vec3::ZERO));
        assert!(w.move_by(actor, -Vec3::X * 0.5).unwrap().entered.is_empty());
        assert!(w.teleport(actor, -Vec3::X * 2.));
        let motion = w.move_by(actor, Vec3::X * 4.).unwrap();
        assert_eq!(motion.entered, &[first, second]);
    }

    #[test]
    fn catchup_is_bounded_and_fractional_ticks_survive() {
        let mut clock = FixedClock::default();
        assert_eq!(clock.ticks(f32::INFINITY), 0);
        assert_eq!(clock.ticks(-1.), 0);
        assert_eq!(clock.ticks(0.5 / HZ), 0);
        assert_eq!(clock.ticks(10.), 6);
        assert_eq!(clock.ticks(0.5 / HZ), 1);
    }
}
