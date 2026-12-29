//! Fixed-step simulation. Games submit ordered edits, never render poses.
//! Tick zero publishes the initial state. Every later tick advances the existing
//! [Physics] solver by 1/60 s. No surface, clock, JavaScript or GPU is needed.
//!
//! ```
//! use tide3d::{Vec3, simulation::{Command, Handle, Kind, Simulation}};
//! let mut game = Simulation::default();
//! let player = Handle { slot: 1, generation: 1 };
//! game.step(0, &[Command::Attach {
//!     handle: player, kind: Kind::Dynamic, position: Vec3::ZERO, size: Vec3::ONE,
//! }]).unwrap();
//! let view = game.step(1, &[Command::Impulse(player, Vec3::X * 6.)]).unwrap();
//! assert!((view.bodies[0].position.x - 0.1).abs() < 1e-6);
//! ```

use crate::{
    Vec3,
    gameplay::{Physics, Ramp, RigidBody},
    world::{Entity, Shape, World},
};
use std::{
    collections::{BTreeMap, BTreeSet},
    fmt,
};

#[cfg(feature = "character")]
mod character;
mod query;
#[cfg(test)]
mod tests;
mod wire;
pub use query::{QueryFilter, RayHit};

// Integers in the v1 interface must round-trip through an f32.
const MAX_ID: u32 = (1 << 24) - 1;

/// Local to one simulation. A slot starts at generation 1 and advances on reuse.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct Handle {
    pub slot: u32,
    pub generation: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Static = 1,
    Dynamic = 2,
    Sensor = 3,
    /// Nonblocking zone with enter and exit transitions for each dynamic body.
    Trigger = 9,
    /// Solid, fixed wedges rising along the named world axis.
    RampPosX = 10,
    RampNegX = 11,
    RampPosZ = 12,
    RampNegZ = 13,
    /// Vertical capsule. X and Z are the diameter, Y is the full height.
    Character = 14,
    /// Translating solid box. Submit a target on each tick it should move.
    Kinematic = 15,
}

impl Kind {
    fn ramp(self) -> Option<Ramp> {
        match self {
            Self::RampPosX => Some(Ramp::PosX),
            Self::RampNegX => Some(Ramp::NegX),
            Self::RampPosZ => Some(Ramp::PosZ),
            Self::RampNegZ => Some(Ramp::NegZ),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub enum Command {
    /// Vertical acceleration, zero or negative. Only valid at tick 0.
    Gravity(f32),
    /// World-space box center and full dimensions, independent of visual parents.
    Attach {
        handle: Handle,
        kind: Kind,
        position: Vec3,
        size: Vec3,
    },
    /// Configure spatial queries only. Layer 0..31 and world Y angle in radians.
    /// Nonzero yaw requires a box. Physical contact settings are unaffected.
    QueryShape {
        handle: Handle,
        layer: u8,
        yaw: f32,
    },
    /// Physical contact layers, separate from read-only query layers.
    /// Nonzero yaw turns a fixed or kinematic box, including its query shape.
    Collision {
        handle: Handle,
        layer: u8,
        mask: u32,
        yaw: f32,
    },
    /// Configure box surface response. Only dynamic boxes can change mass.
    Surface {
        handle: Handle,
        mass: f32,
        friction: f32,
        restitution: f32,
    },
    /// Set X and Z velocities in world units/s. Preserve vertical velocity.
    Move(Handle, f32, f32),
    /// Set the world-space target for a kinematic box. Last target wins.
    MoveTo(Handle, Vec3),
    /// Linear impulse. Characters use unit mass.
    Impulse(Handle, Vec3),
    /// Snap the center and reset velocity. The jump itself does not sweep sensors.
    Teleport(Handle, Vec3),
    Remove(Handle),
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ContactSettings {
    pub layer: u8,
    pub mask: u32,
    pub yaw: f32,
    pub mass: f32,
    pub friction: f32,
    pub restitution: f32,
}
impl Default for ContactSettings {
    fn default() -> Self {
        Self {
            layer: 0,
            mask: u32::MAX,
            yaw: 0.,
            mass: 1.,
            friction: 0.,
            restitution: 0.,
        }
    }
}

impl ContactSettings {
    pub fn accepts(&self, other: &Self) -> bool {
        (self.mask & (1 << other.layer)) != 0 && (other.mask & (1 << self.layer)) != 0
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Body {
    pub contact: ContactSettings,
    pub handle: Handle,
    pub kind: Kind,
    pub position: Vec3,
    pub size: Vec3,
    pub velocity: Vec3,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Event {
    /// Dynamic body and its collision partner, at most once per pair per tick.
    Contact(Handle, Handle),
    /// Dynamic body and sensor. Gameplay decides whether to remove the sensor.
    SensorEnter(Handle, Handle),
    /// Dynamic body and persistent zone. A swept pass can exit on this same tick.
    TriggerEnter(Handle, Handle),
    /// Leaving a live zone, including via teleport. Removal silently drops pairs.
    TriggerExit(Handle, Handle),
}

#[derive(Debug, PartialEq)]
pub struct Snapshot {
    pub tick: u32,
    pub bodies: Vec<Body>,
    pub events: Vec<Event>,
}

#[derive(Debug)]
pub struct Error {
    pub code: &'static str,
    pub tick: u32,
    pub handle: Option<Handle>,
    pub help: &'static str,
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{} tick={}", self.code, self.tick)?;
        if let Some(h) = self.handle {
            write!(f, " slot={} generation={}", h.slot, h.generation)?;
        }
        write!(f, " {}", self.help)
    }
}
impl std::error::Error for Error {}

struct Collider {
    contact: ContactSettings,
    query_layer: u8,
    // Precomputed sine and cosine of the explicit box query orientation.
    query_yaw: (f32, f32),
    explicit_query: bool,
    handle: Handle,
    kind: Kind,
    size: Vec3,
}

#[derive(Default)]
struct Motor {
    velocity: Vec3,
    support: Option<Handle>,
}

/// Ground contact from the last published tick. A missing support means airborne.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct CharacterState {
    pub handle: Handle,
    pub support: Option<Handle>,
}

// Retain the last generation even when empty. The same record stages a small
// copy of each touched body during validation, leaving the live ECS unchanged.
struct Slot<T> {
    generation: u32,
    live: Option<T>,
}

pub struct Simulation {
    world: World,
    physics: Physics,
    #[cfg(feature = "character")]
    solids: character::Solids,
    slots: BTreeMap<u32, Slot<Entity>>,
    inside: BTreeSet<(Handle, Handle)>,
    next_tick: u32,
}

impl Default for Simulation {
    fn default() -> Self {
        Self {
            world: World::new([f32::MIN; 2], [f32::MAX; 2]),
            // No implicit floor in the authoring API. Only attached solids block.
            physics: Physics::new().ground(f32::MIN).gravity(0.),
            #[cfg(feature = "character")]
            solids: character::Solids::default(),
            slots: BTreeMap::new(),
            inside: BTreeSet::new(),
            next_tick: 0,
        }
    }
}

impl Simulation {
    fn read(&self, entity: Entity) -> Body {
        let collider = self.world.get::<Collider>(entity).unwrap();
        Body {
            contact: collider.contact,
            handle: collider.handle,
            kind: collider.kind,
            position: self.world.position(entity).unwrap(),
            size: collider.size,
            velocity: if collider.kind == Kind::Character {
                self.world.get::<Motor>(entity).unwrap().velocity
            } else {
                self.world
                    .get::<RigidBody>(entity)
                    .map_or(Vec3::ZERO, RigidBody::velocity)
            },
        }
    }

    /// Read the support of every live character, sorted by handle.
    pub fn character_states(&self) -> Vec<CharacterState> {
        let mut states: Vec<_> = self
            .world
            .query2::<Collider, Motor>()
            .map(|(_, collider, motor)| CharacterState {
                handle: collider.handle,
                support: motor.support,
            })
            .collect();
        states.sort_unstable_by_key(|s| s.handle);
        states
    }

    /// Validate the full ordered batch before applying any changes. A rejected
    /// batch can be corrected and resubmitted for the same tick.
    pub fn step(&mut self, tick: u32, commands: &[Command]) -> Result<Snapshot, Error> {
        let fail = |code, handle, help| Error {
            code,
            tick,
            handle,
            help,
        };
        if tick != self.next_tick || tick > MAX_ID {
            return Err(fail(
                "TIDE_INVALID_TICK",
                None,
                "start at 0 and submit consecutive ticks",
            ));
        }
        let mut edits = BTreeMap::new();
        let mut origins = BTreeMap::new();
        let mut query_shapes = BTreeMap::new();
        let mut teleported = BTreeSet::new();
        let mut gravity = None;
        for &command in commands {
            let handle = match command {
                Command::Gravity(y) => {
                    if tick != 0 || !(-1e12..=0.).contains(&y) {
                        return Err(fail(
                            "TIDE_INVALID_GRAVITY",
                            None,
                            "set a nonpositive Y acceleration at tick 0",
                        ));
                    }
                    gravity = Some(y);
                    continue;
                }
                Command::Attach { handle, .. }
                | Command::QueryShape { handle, .. }
                | Command::Collision { handle, .. }
                | Command::Surface { handle, .. }
                | Command::Move(handle, ..)
                | Command::MoveTo(handle, _)
                | Command::Impulse(handle, _)
                | Command::Teleport(handle, _)
                | Command::Remove(handle) => handle,
            };
            let invalid = |code, help| fail(code, Some(handle), help);
            if !(1..=MAX_ID).contains(&handle.slot) || !(1..=MAX_ID).contains(&handle.generation) {
                return Err(invalid(
                    "TIDE_INVALID_HANDLE",
                    "use positive 24-bit slot and generation",
                ));
            }
            let entry = edits.entry(handle.slot).or_insert_with(|| {
                let old = self.slots.get(&handle.slot);
                Slot {
                    generation: old.map_or(0, |s| s.generation),
                    live: old.and_then(|s| s.live).map(|entity| self.read(entity)),
                }
            });
            let stale = || {
                invalid(
                    "TIDE_STALE_HANDLE",
                    "use a live handle or increment generation after removal",
                )
            };
            if let Command::Attach {
                kind,
                position,
                size,
                ..
            } = command
            {
                if entry.live.is_some() || handle.generation != entry.generation + 1 {
                    return Err(stale());
                }
                if kind == Kind::Character && !cfg!(feature = "character") {
                    return Err(invalid(
                        "TIDE_CHARACTER_DISABLED",
                        "enable the character feature",
                    ));
                }
                entry.generation = handle.generation;
                entry.live = Some(Body {
                    contact: ContactSettings::default(),
                    handle,
                    kind,
                    position,
                    size,
                    velocity: Vec3::ZERO,
                });
            } else {
                let body = entry
                    .live
                    .as_mut()
                    .filter(|b| b.handle == handle)
                    .ok_or_else(stale)?;
                match command {
                    Command::Remove(_) => {
                        entry.live = None;
                        continue;
                    }
                    Command::QueryShape { layer, yaw, .. } => {
                        if layer >= 32
                            || !(-1e12..=1e12).contains(&yaw)
                            || (yaw != 0.
                                && (body.kind.ramp().is_some() || body.kind == Kind::Character))
                        {
                            return Err(invalid(
                                "TIDE_INVALID_QUERY_SHAPE",
                                "use layer 0..31 and finite yaw up to 1e12 for boxes only",
                            ));
                        }
                        query_shapes.insert(handle, (layer, yaw.sin_cos()));
                    }
                    Command::Collision {
                        layer, mask, yaw, ..
                    } => {
                        if layer >= 32
                            || !(-1e12..=1e12).contains(&yaw)
                            || (yaw != 0. && !matches!(body.kind, Kind::Static | Kind::Kinematic))
                        {
                            return Err(invalid(
                                "TIDE_INVALID_COLLISION",
                                "use layer 0..31 and physical yaw only on static and kinematic boxes",
                            ));
                        }
                        body.contact.layer = layer;
                        body.contact.mask = mask;
                        body.contact.yaw = yaw;
                    }
                    Command::Surface {
                        mass,
                        friction,
                        restitution,
                        ..
                    } => {
                        if !matches!(body.kind, Kind::Dynamic | Kind::Static | Kind::Kinematic)
                            || !(1e-6..=1e12).contains(&mass)
                            || (mass != 1. && body.kind != Kind::Dynamic)
                            || !(0. ..=1.).contains(&friction)
                            || !(0. ..=1.).contains(&restitution)
                        {
                            return Err(invalid(
                                "TIDE_INVALID_SURFACE",
                                "use dynamic mass 1e-6..1e12 and box friction/restitution in [0,1]",
                            ));
                        }
                        body.contact.mass = mass;
                        body.contact.friction = friction;
                        body.contact.restitution = restitution;
                    }
                    Command::Teleport(_, position) => {
                        body.position = position;
                        body.velocity = Vec3::ZERO;
                        origins.remove(&handle);
                        teleported.insert(handle);
                    }
                    Command::MoveTo(_, target) => {
                        if body.kind != Kind::Kinematic {
                            return Err(invalid(
                                "TIDE_NOT_KINEMATIC",
                                "moveTo requires a kinematic box",
                            ));
                        }
                        origins.entry(handle).or_insert(body.position);
                        body.position = target;
                    }
                    _ if !matches!(body.kind, Kind::Dynamic | Kind::Character) => {
                        return Err(invalid(
                            "TIDE_NOT_DYNAMIC",
                            "use teleport for static bodies, sensors and triggers",
                        ));
                    }
                    Command::Move(_, x, z) => body.velocity = Vec3::new(x, body.velocity.y, z),
                    Command::Impulse(_, impulse) => {
                        if !impulse.is_finite() || impulse.abs().max_element() > 1e12 {
                            return Err(invalid(
                                "TIDE_INVALID_VALUE",
                                "use finite impulses up to 1e12",
                            ));
                        }
                        body.velocity += impulse / body.contact.mass;
                    }
                    _ => unreachable!(),
                }
            }
            let body = entry.live.as_ref().unwrap();
            if body.kind == Kind::Character
                && (body.size.x != body.size.z || body.size.y < body.size.x || body.size.x < 1e-3)
            {
                return Err(invalid(
                    "TIDE_INVALID_VALUE",
                    "use [diameter, full height, diameter] with height >= diameter >= 0.001",
                ));
            }
            // Leave headroom for intermediate differences and collision impulses.
            let valid = |v: Vec3| v.is_finite() && v.abs().max_element() <= 1e12;
            if !valid(body.position)
                || !valid(body.velocity)
                || !valid(body.size)
                || (body.size * 0.5).min_element() <= 0.
                || (body.kind.ramp().is_some() && body.size.min_element() < 1e-6)
            {
                return Err(invalid(
                    "TIDE_INVALID_VALUE",
                    "use finite vectors up to 1e12 and positive box dimensions",
                ));
            }
        }

        if let Some(y) = gravity {
            self.physics = Physics::new().ground(f32::MIN).gravity(-y);
        }
        for (slot, edit) in edits {
            let reset = edit.live.is_some_and(|b| teleported.contains(&b.handle));
            let query_shape = edit.live.and_then(|b| query_shapes.remove(&b.handle));
            self.commit(slot, edit, reset);
            if let Some((layer, yaw)) = query_shape {
                let entity = self.slots[&slot].live.unwrap();
                let collider = self.world.get_mut::<Collider>(entity).unwrap();
                collider.query_layer = layer;
                collider.explicit_query = true;
                collider.query_yaw = yaw;
            }
        }
        self.next_tick += 1;
        Ok(self.advance(tick, &origins))
    }

    fn commit(&mut self, slot: u32, edit: Slot<Body>, reset: bool) {
        let old = self.slots.entry(slot).or_insert(Slot {
            generation: 0,
            live: None,
        });
        if (old.generation != edit.generation || edit.live.is_none())
            && let Some(entity) = old.live.take()
        {
            self.world.despawn(entity);
        }
        old.generation = edit.generation;
        if let Some(body) = edit.live {
            let entity = *old.live.get_or_insert_with(|| {
                let entity = self.world.spawn(body.position, Shape::Actor);
                self.world.insert(
                    entity,
                    Collider {
                        contact: ContactSettings::default(),
                        query_layer: 0,
                        query_yaw: (0., 1.),
                        explicit_query: false,
                        handle: body.handle,
                        kind: body.kind,
                        size: body.size,
                    },
                );
                entity
            });
            let collider = self.world.get_mut::<Collider>(entity).unwrap();
            if body.contact.yaw != collider.contact.yaw && !collider.explicit_query {
                collider.query_yaw = body.contact.yaw.sin_cos();
            }
            collider.contact = body.contact;
            self.world.teleport(entity, body.position);
            let rigid = match body.kind {
                Kind::Sensor | Kind::Trigger => return,
                Kind::Static | Kind::Kinematic => RigidBody::fixed(body.size),
                Kind::Character => {
                    let support = self
                        .world
                        .get::<Motor>(entity)
                        .and_then(|m| m.support)
                        .filter(|_| !reset);
                    self.world.insert(
                        entity,
                        Motor {
                            velocity: body.velocity,
                            support,
                        },
                    );
                    return;
                }
                kind if kind.ramp().is_some() => RigidBody::ramp(body.size, kind.ramp().unwrap()),
                Kind::Dynamic => RigidBody::new(body.size)
                    .mass(body.contact.mass)
                    .moving(body.velocity),
                _ => unreachable!(),
            };
            self.world.insert(
                entity,
                rigid
                    .collisions(body.contact.layer, body.contact.mask)
                    .oriented(body.contact.yaw)
                    .friction(body.contact.friction)
                    .bounce(body.contact.restitution),
            );
        }
    }

    fn advance(&mut self, tick: u32, origins: &BTreeMap<Handle, Vec3>) -> Snapshot {
        let mut events = Vec::new();
        let mut starts = BTreeMap::new();
        if tick > 0 {
            for (entity, c) in self.world.query::<Collider>() {
                if matches!(c.kind, Kind::Dynamic | Kind::Character) {
                    starts.insert(c.handle, self.world.position(entity).unwrap());
                }
            }
            for hit in self.physics.step(&mut self.world) {
                if let Some(other) = hit.other {
                    let handle = |e| self.world.get::<Collider>(e).unwrap().handle;
                    events.push(Event::Contact(handle(hit.body), handle(other)));
                }
            }
        }
        let mut bodies: Vec<_> = self
            .world
            .query::<Collider>()
            .map(|(e, _)| self.read(e))
            .collect();
        bodies.sort_unstable_by_key(|b| b.handle);
        if tick > 0 {
            for body in &mut bodies {
                if let Some(start) = origins.get(&body.handle) {
                    body.velocity = (body.position - *start) * crate::world::HZ;
                }
            }
        }
        #[cfg(feature = "character")]
        self.advance_characters(tick, &mut bodies, &mut events);
        if tick > 0 {
            let sensors: Vec<_> = bodies
                .iter()
                .filter(|b| matches!(b.kind, Kind::Sensor | Kind::Trigger))
                .collect();
            let mut inside = BTreeSet::new();
            for actor in bodies
                .iter()
                .filter(|b| matches!(b.kind, Kind::Dynamic | Kind::Character))
            {
                for sensor in &sensors {
                    let pair = (actor.handle, sensor.handle);
                    if !actor.contact.accepts(&sensor.contact) {
                        if sensor.kind == Kind::Trigger && self.inside.contains(&pair) {
                            events.push(Event::TriggerExit(pair.0, pair.1));
                        }
                        continue;
                    }
                    let half = (actor.size + sensor.size) * 0.5;
                    let start = starts[&actor.handle] - sensor.position;
                    let end = actor.position - sensor.position;
                    let overlaps = end.abs().cmple(half).all();
                    let previous = self.inside.contains(&pair);
                    let crossed = overlaps || (!previous && intersects(start, end, half));
                    #[cfg(feature = "character")]
                    let (overlaps, crossed) = if crossed && actor.kind == Kind::Character {
                        character::sensor_contact(actor, sensor, start, end)
                    } else {
                        (overlaps, crossed)
                    };
                    if overlaps {
                        inside.insert(pair);
                    }
                    let entered = !previous && crossed;
                    if sensor.kind == Kind::Trigger {
                        if entered {
                            events.push(Event::TriggerEnter(pair.0, pair.1));
                        }
                        // A swept pass-through must not leave a switch held. Only
                        // live pairs reach this point, even after slot reuse.
                        if !overlaps && (previous || entered) {
                            events.push(Event::TriggerExit(pair.0, pair.1));
                        }
                    } else if entered {
                        events.push(Event::SensorEnter(pair.0, pair.1));
                    }
                }
            }
            self.inside = inside;
        }
        events.sort_unstable();
        events.dedup();
        Snapshot {
            tick,
            bodies,
            events,
        }
    }
}

// Segment against the sensor expanded by the actor's half dimensions. Use the
// actual endpoints after solid collision resolution, never the intended target.
fn intersects(start: Vec3, end: Vec3, half: Vec3) -> bool {
    let mut enter = 0f32;
    let mut exit = 1f32;
    for axis in 0..3 {
        let speed = end[axis] - start[axis];
        if speed == 0. {
            if start[axis].abs() > half[axis] {
                return false;
            }
        } else {
            let a = (-half[axis] - start[axis]) / speed;
            let b = (half[axis] - start[axis]) / speed;
            enter = enter.max(a.min(b));
            exit = exit.min(a.max(b));
        }
    }
    enter <= exit
}
