//! Fixed-step dynamics for translating boxes. Bodies are ordinary World components.
use super::{Action, Character, CharacterMotion, Input};
use crate::{
    Vec3,
    world::{Entity, HZ, Shape, World},
};

const DT: f32 = 1. / HZ;
const EPS: f32 = 1.0e-5;
const SLEEP_SPEED: f32 = 0.5;

/// Axis-aligned collider with a fixed orientation. Positions are box centers.
/// Dimensions and masses must be finite and positive.
#[derive(Clone, Copy, Debug)]
pub struct RigidBody {
    half: Vec3,
    inverse_mass: f32,
    velocity: Vec3,
    restitution: f32,
}

impl RigidBody {
    /// A dynamic box with full dimensions, unit mass and no bounce.
    pub fn new(size: Vec3) -> Self {
        let half = size * 0.5;
        assert!(half.is_finite() && half.min_element() > 0.);
        Self {
            half,
            inverse_mass: 1.,
            velocity: Vec3::ZERO,
            restitution: 0.,
        }
    }
    pub fn cube(side: f32) -> Self {
        Self::new(Vec3::splat(side))
    }
    /// Immovable box. Characters can walk and jump onto the top face.
    pub fn fixed(size: Vec3) -> Self {
        Self {
            inverse_mass: 0.,
            ..Self::new(size)
        }
    }
    pub fn is_fixed(&self) -> bool {
        self.inverse_mass == 0.
    }
    pub fn mass(mut self, kilograms: f32) -> Self {
        assert!(kilograms.is_finite() && kilograms > 0. && kilograms.recip().is_finite());
        self.inverse_mass = kilograms.recip();
        self
    }
    /// Restitution in [0, 1]. Collisions take the larger of the two values.
    pub fn bounce(mut self, value: f32) -> Self {
        assert!((0. ..=1.).contains(&value));
        self.restitution = value;
        self
    }
    pub fn velocity(&self) -> Vec3 {
        self.velocity
    }
    /// World-space linear impulse. Returns false for static or invalid impulses.
    pub fn impulse(&mut self, impulse: Vec3) -> bool {
        let next = self.velocity + impulse * self.inverse_mass;
        if self.is_fixed() || !next.is_finite() {
            return false;
        }
        self.velocity = next;
        true
    }
}

/// An impact with an incoming speed above the resting threshold.
/// The normal points from `other` toward `body`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Contact {
    pub body: Entity,
    /// None denotes the infinite ground plane.
    pub other: Option<Entity>,
    pub normal: Vec3,
    pub position: Vec3,
    pub speed: f32,
}

#[derive(Clone, Copy)]
struct BoxState {
    supported: bool,
    id: Entity,
    center: Vec3,
    body: RigidBody,
}

#[derive(Clone, Copy)]
struct Hit {
    a: usize,
    b: Option<usize>,
    normal: Vec3,
    time: f32,
    depth: f32,
}

// Intersect the interval of overlap along each axis of the relative sweep.
// A pair touching at rest on one axis may slide freely on the other axes.
fn sweep(offset: Vec3, velocity: Vec3, extent: Vec3, limit: f32) -> Option<(f32, Vec3, f32)> {
    let overlap = extent - offset.abs();
    let depth = overlap.min_element();
    if depth > 0. {
        let axis = if depth == overlap.y {
            1
        } else if depth == overlap.x {
            0
        } else {
            2
        };
        let mut normal = Vec3::ZERO;
        normal[axis] = offset[axis].signum();
        return Some((0., normal, depth));
    }
    let mut enter = f32::NEG_INFINITY;
    let mut leave = f32::INFINITY;
    let mut normal = Vec3::ZERO;
    for axis in 0..3 {
        let speed = velocity[axis];
        if speed == 0. {
            if overlap[axis] <= 0. {
                return None;
            }
            continue;
        }
        let t0 = (-extent[axis] - offset[axis]) / speed;
        let t1 = (extent[axis] - offset[axis]) / speed;
        let first = t0.min(t1);
        if first > enter {
            enter = first;
            normal = Vec3::ZERO;
            normal[axis] = -speed.signum();
        }
        leave = leave.min(t0.max(t1));
    }
    (enter >= 0. && enter <= limit && leave > enter).then_some((enter, normal, 0.))
}

impl BoxState {
    fn min_x(&self, dt: f32) -> f32 {
        self.center.x - self.body.half.x + (self.body.velocity.x * dt).min(0.)
    }
    fn max_x(&self, dt: f32) -> f32 {
        self.center.x + self.body.half.x + (self.body.velocity.x * dt).max(0.)
    }
}

/// A reusable 60 Hz contact solver. The World owns all persistent body state.
/// Removing an entity also removes its collider and its velocity.
pub struct Physics {
    ground: f32,
    gravity: f32,
    step_height: f32,
    boxes: Vec<BoxState>,
    hits: Vec<Hit>,
    contacts: Vec<Contact>,
    saturated: bool,
}

impl Default for Physics {
    fn default() -> Self {
        Self {
            ground: 0.,
            gravity: 15.,
            step_height: 0.3,
            boxes: Vec::new(),
            hits: Vec::new(),
            contacts: Vec::new(),
            saturated: false,
        }
    }
}

impl Physics {
    pub fn new() -> Self {
        Self::default()
    }
    pub fn ground(mut self, y: f32) -> Self {
        assert!(y.is_finite());
        self.ground = y;
        self
    }
    pub fn gravity(mut self, acceleration: f32) -> Self {
        assert!(acceleration.is_finite() && acceleration >= 0.);
        self.gravity = acceleration;
        self
    }
    pub fn step_height(mut self, height: f32) -> Self {
        assert!(height.is_finite() && height >= 0.);
        self.step_height = height;
        self
    }
    pub fn add(&self, world: &mut World, center: Vec3, body: RigidBody) -> Entity {
        let id = world.spawn(center, Shape::Actor);
        world.insert(id, body);
        id
    }
    /// True if the last tick exhausted its contact budget and stopped early.
    pub fn saturated(&self) -> bool {
        self.saturated
    }

    /// Advance once per fixed tick, before moving characters. Contact records
    /// remain available until the next step, independent of World borrows.
    pub fn step(&mut self, world: &mut World) -> &[Contact] {
        self.contacts.clear();
        self.boxes.clear();
        for (id, &body) in world.query::<RigidBody>() {
            let center = world.position(id).expect("live component");
            let mut state = BoxState {
                id,
                center,
                body,
                supported: false,
            };
            if !body.is_fixed() {
                state.body.velocity.y -= self.gravity * DT;
            }
            self.boxes.push(state);
        }
        let mut remaining = DT;
        // At each instant resolve all tied earliest impacts. Stop conservatively
        // rather than extrapolating through a wall during pathological pileups.
        for _ in 0..24 {
            let dt = self.find_hits(remaining);
            for state in &mut self.boxes {
                state.center += state.body.velocity * dt;
            }
            remaining -= dt;
            for i in 0..self.hits.len() {
                self.resolve(self.hits[i]);
            }
            if remaining <= 0. {
                break;
            }
        }
        self.saturated = remaining > 0.;
        for state in &mut self.boxes {
            if state.body.is_fixed() || !world.teleport(state.id, state.center) {
                continue;
            }
            let actual = world.position(state.id).unwrap();
            for axis in [0, 2] {
                if actual[axis] != state.center[axis] {
                    state.body.velocity[axis] = 0.;
                }
            }
            *world.get_mut::<RigidBody>(state.id).unwrap() = state.body;
        }
        &self.contacts
    }

    // Sort by swept left bound, discarding nonoverlapping X intervals before
    // narrow phase. Preserve the ECS order for equal sort keys.
    fn find_hits(&mut self, dt: f32) -> f32 {
        let mut first = dt;
        let boxes = &mut self.boxes;
        boxes.sort_by(|a, b| a.min_x(dt).total_cmp(&b.min_x(dt)));
        let hits = &mut self.hits;
        hits.clear();
        let mut record = |hit: Hit| {
            if hit.time < first {
                first = hit.time;
                hits.clear();
            }
            if hit.time == first {
                hits.push(hit);
            }
        };
        for (i, a) in boxes.iter().enumerate() {
            let gap = a.center.y - (self.ground + a.body.half.y);
            if !a.body.is_fixed() && (gap < 0. || a.body.velocity.y < 0.) {
                let time = if gap <= 0. {
                    0.
                } else {
                    -gap / a.body.velocity.y
                };
                record(Hit {
                    a: i,
                    b: None,
                    normal: Vec3::Y,
                    time,
                    depth: (-gap).max(0.),
                });
            }
            let right = a.max_x(dt);
            for (j, b) in boxes.iter().enumerate().skip(i + 1) {
                if b.min_x(dt) > right {
                    break;
                }
                if a.body.is_fixed() && b.body.is_fixed() {
                    continue;
                }
                let (ai, bi, a, b) = if a.body.is_fixed() {
                    (j, i, b, a)
                } else {
                    (i, j, a, b)
                };
                if let Some((time, normal, depth)) = sweep(
                    a.center - b.center,
                    a.body.velocity - b.body.velocity,
                    a.body.half + b.body.half,
                    dt,
                ) {
                    record(Hit {
                        a: ai,
                        b: Some(bi),
                        normal,
                        time,
                        depth,
                    });
                }
            }
        }
        first
    }

    fn resolve(&mut self, hit: Hit) {
        let a = self.boxes[hit.a];
        let b = hit.b.map(|i| self.boxes[i]);
        let n = hit.normal;
        // A supported lower body cannot absorb another downward impulse
        // into its support. Propagate that constraint up a resting stack.
        let inv_a = if n.y < 0. && a.supported {
            0.
        } else {
            a.body.inverse_mass
        };
        let inv_b = b.map_or(0., |b| {
            if n.y > 0. && b.supported {
                0.
            } else {
                b.body.inverse_mass
            }
        });
        let inv = inv_a + inv_b;
        // A body wedged between a floor and a too-low ceiling has no
        // admissible correction. Let the bounded solver flag saturation.
        if inv == 0. || !inv.is_finite() {
            return;
        }
        let delta = a.body.velocity - b.map_or(Vec3::ZERO, |b| b.body.velocity);
        let speed = (-delta.dot(n)).max(0.);
        let bounce = if speed < SLEEP_SPEED {
            0.
        } else {
            a.body.restitution.max(b.map_or(0., |b| b.body.restitution))
        };
        let correction = if hit.depth > 0. { hit.depth + EPS } else { 0. };
        let impulse = n * (speed * (1. + bounce));
        let a_mut = &mut self.boxes[hit.a];
        a_mut.center += n * (correction * inv_a / inv);
        a_mut.body.velocity += impulse * (inv_a / inv);
        if let Some(i) = hit.b {
            self.boxes[i].center -= n * (correction * inv_b / inv);
            self.boxes[i].body.velocity -= impulse * (inv_b / inv);
        }
        if n.y > 0. && inv_b == 0. {
            self.boxes[hit.a].supported = self.boxes[hit.a].body.velocity.y.abs() < EPS;
        }
        if n.y < 0.
            && inv_a == 0.
            && let Some(i) = hit.b
        {
            self.boxes[i].supported = self.boxes[i].body.velocity.y.abs() < EPS;
        }
        if speed >= SLEEP_SPEED {
            let mut point = a.center - a.body.half * n;
            if let Some(b) = b {
                let lo = (a.center - a.body.half).max(b.center - b.body.half);
                let hi = (a.center + a.body.half).min(b.center + b.body.half);
                point = (lo + hi) * 0.5;
            }
            self.contacts.push(Contact {
                body: a.id,
                other: b.map(|b| b.id),
                normal: n,
                position: point,
                speed,
            });
        }
    }
}

impl Physics {
    fn surface(&self, world: &World, p: Vec3) -> f32 {
        let mut ground = self.ground;
        for (id, body) in world.query::<RigidBody>() {
            if !body.is_fixed() {
                continue;
            }
            let center = world.position(id).unwrap();
            let d = (p - center).abs();
            if d.x <= body.half.x && d.z <= body.half.z {
                ground = ground.max(center.y + body.half.y);
            }
        }
        ground
    }

    fn blocker(&self, world: &World, foot: Vec3, velocity: Vec3, reach: f32) -> Option<Entity> {
        let mut nearest = DT;
        let mut obstacle = None;
        for (id, body) in world.query::<RigidBody>() {
            if !body.is_fixed() {
                continue;
            }
            let center = world.position(id).unwrap();
            if center.y + body.half.y <= reach + EPS {
                continue;
            }
            let mut offset = foot - center;
            offset.y = 0.;
            if let Some((time, _, _)) = sweep(offset, velocity, body.half, nearest) {
                obstacle = Some(id);
                nearest = time;
            }
        }
        obstacle
    }
}

impl Character {
    /// Walk on the ground and on fixed boxes, climb low steps and drop off edges.
    /// This controller stores the actual foot Y in World. Spawn on or above
    /// the surface. Raised platforms are solid columns for the point controller.
    /// Ordinary World obstacles and triggers keep their XZ behavior.
    pub fn step_on<'a>(
        &'a mut self,
        world: &mut World,
        input: &Input,
        physics: &Physics,
    ) -> Option<CharacterMotion<'a>> {
        let from = world.position(self.actor)?;
        let floor = physics.surface(world, from);
        let standing = from.y <= floor + EPS && self.vertical <= 0.;
        let jumped = standing && input.pressed(Action::Jump);
        let vertical = if jumped {
            self.movement.jump_speed
        } else if standing {
            0.
        } else {
            self.vertical
        };
        let velocity = self.desired_velocity(input);
        let reach = if standing {
            floor + physics.step_height
        } else {
            from.y
        };
        let obstacle = physics.blocker(world, from, velocity, reach);
        let motion = world.step(
            self.actor,
            if obstacle.is_some() {
                Vec3::ZERO
            } else {
                velocity
            },
        )?;
        let blocked_by = obstacle.or(motion.blocked_by);
        self.entered.clear();
        self.entered.extend_from_slice(motion.entered);
        let mut position = motion.position;
        self.horizontal = (position - from) * HZ;
        let target_floor = physics.surface(world, position);
        self.vertical = vertical - self.movement.gravity * DT;
        let base = if standing { floor } else { from.y };
        position.y = (base + self.vertical * DT).max(target_floor);
        self.height = position.y - target_floor;
        let landed = !standing && self.height == 0.;
        if self.height == 0. {
            self.vertical = 0.;
        }
        world.teleport(self.actor, position);
        let state = self.advance_animation(input);
        Some(CharacterMotion {
            position,
            blocked_by,
            entered: &self.entered,
            state,
            jumped,
            landed,
        })
    }
}
