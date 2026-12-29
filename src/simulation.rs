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

mod query;
#[cfg(test)]
mod tests;
mod wire;
pub use query::RayHit;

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
    /// Set X and Z velocities in world units/s. Preserve vertical velocity.
    Move(Handle, f32, f32),
    /// Linear impulse on a unit-mass dynamic body.
    Impulse(Handle, Vec3),
    /// Snap the center and reset velocity. The jump itself does not sweep sensors.
    Teleport(Handle, Vec3),
    Remove(Handle),
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Body {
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
    handle: Handle,
    kind: Kind,
    size: Vec3,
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
            handle: collider.handle,
            kind: collider.kind,
            position: self.world.position(entity).unwrap(),
            size: collider.size,
            velocity: self
                .world
                .get::<RigidBody>(entity)
                .map_or(Vec3::ZERO, RigidBody::velocity),
        }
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
                | Command::Move(handle, ..)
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
                entry.generation = handle.generation;
                entry.live = Some(Body {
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
                    Command::Teleport(_, position) => {
                        body.position = position;
                        body.velocity = Vec3::ZERO;
                    }
                    _ if body.kind != Kind::Dynamic => {
                        return Err(invalid(
                            "TIDE_NOT_DYNAMIC",
                            "use teleport for static bodies, sensors and triggers",
                        ));
                    }
                    Command::Move(_, x, z) => body.velocity = Vec3::new(x, body.velocity.y, z),
                    Command::Impulse(_, impulse) => body.velocity += impulse,
                    _ => unreachable!(),
                }
            }
            let body = entry.live.as_ref().unwrap();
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
            self.commit(slot, edit);
        }
        self.next_tick += 1;
        Ok(self.advance(tick))
    }

    fn commit(&mut self, slot: u32, edit: Slot<Body>) {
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
                        handle: body.handle,
                        kind: body.kind,
                        size: body.size,
                    },
                );
                entity
            });
            self.world.teleport(entity, body.position);
            let rigid = match body.kind {
                Kind::Sensor | Kind::Trigger => return,
                Kind::Static => RigidBody::fixed(body.size),
                kind if kind.ramp().is_some() => RigidBody::ramp(body.size, kind.ramp().unwrap()),
                Kind::Dynamic => {
                    let mut rigid = RigidBody::new(body.size);
                    rigid.impulse(body.velocity);
                    rigid
                }
                _ => unreachable!(),
            };
            self.world.insert(entity, rigid);
        }
    }

    fn advance(&mut self, tick: u32) -> Snapshot {
        let mut events = Vec::new();
        let mut starts = BTreeMap::new();
        if tick > 0 {
            for (entity, c) in self.world.query::<Collider>() {
                if c.kind == Kind::Dynamic {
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
            let sensors: Vec<_> = bodies
                .iter()
                .filter(|b| matches!(b.kind, Kind::Sensor | Kind::Trigger))
                .collect();
            let mut inside = BTreeSet::new();
            for actor in bodies.iter().filter(|b| b.kind == Kind::Dynamic) {
                for sensor in &sensors {
                    let pair = (actor.handle, sensor.handle);
                    let half = (actor.size + sensor.size) * 0.5;
                    let end = actor.position - sensor.position;
                    let overlaps = end.abs().cmple(half).all();
                    if overlaps {
                        inside.insert(pair);
                    }
                    let previous = self.inside.contains(&pair);
                    let entered = !previous
                        && (overlaps
                            || intersects(starts[&actor.handle] - sensor.position, end, half));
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
