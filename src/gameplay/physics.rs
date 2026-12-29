//! Fixed-step dynamics for translating boxes. Bodies are ordinary World components.
mod ramp;
use super::{Action, Character, CharacterMotion, Input};
use crate::{
    Vec3,
    world::{Entity, HZ, Shape, World},
};
pub use ramp::Ramp;

const DT: f32 = 1. / HZ;
const EPS: f32 = 1.0e-5;
const SLEEP_SPEED: f32 = 0.5;

/// Box collider with a fixed orientation. Positions are box centers.
/// Dimensions and masses must be finite and positive.
#[derive(Clone, Copy, Debug)]
pub struct RigidBody {
    half: Vec3,
    ramp: Option<Ramp>,
    inverse_mass: f32,
    velocity: Vec3,
    restitution: f32,
    friction: f32,
    layer: u8,
    mask: u32,
    // Local X and Z of a fixed box, packed as (sin, cos).
    yaw: (f32, f32),
}

impl RigidBody {
    /// A dynamic box with full dimensions, unit mass and no bounce.
    pub fn new(size: Vec3) -> Self {
        let half = size * 0.5;
        assert!(half.is_finite() && half.min_element() > 0.);
        Self {
            half,
            ramp: None,
            inverse_mass: 1.,
            velocity: Vec3::ZERO,
            restitution: 0.,
            friction: 0.,
            layer: 0,
            mask: u32::MAX,
            yaw: (0., 1.),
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
        assert!(
            self.ramp.is_none()
                && kilograms.is_finite()
                && kilograms > 0.
                && kilograms.recip().is_finite()
        );
        self.inverse_mass = kilograms.recip();
        self
    }
    /// Restitution in [0, 1]. Collisions take the larger of the two values.
    pub fn bounce(mut self, value: f32) -> Self {
        assert!((0. ..=1.).contains(&value));
        self.restitution = value;
        self
    }
    /// Coulomb friction on flat box contacts. The higher coefficient wins.
    pub fn friction(mut self, coefficient: f32) -> Self {
        assert!((0. ..=1.).contains(&coefficient));
        self.friction = coefficient;
        self
    }
    /// A contact requires both masks to accept the opposing layer.
    pub fn collisions(mut self, layer: u8, mask: u32) -> Self {
        assert!(layer < 32);
        self.layer = layer;
        self.mask = mask;
        self
    }
    pub(crate) fn oriented(mut self, radians: f32) -> Self {
        debug_assert!(radians == 0. || self.is_fixed() && self.ramp.is_none());
        self.yaw = radians.sin_cos();
        self
    }
    fn accepts(&self, other: &Self) -> bool {
        (self.mask & (1 << other.layer)) != 0 && (other.mask & (1 << self.layer)) != 0
    }
    pub(crate) fn moving(mut self, velocity: Vec3) -> Self {
        self.velocity = velocity;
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
    riding: bool,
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

// Sweep a translating AABB against a yawed fixed box. For two upright boxes
// the separating axes are world Y and each footprint's two edge normals.
// Intersect all five time intervals; the latest entrance supplies the normal.
fn sweep_oriented(
    offset: Vec3,
    velocity: Vec3,
    half: Vec3,
    fixed: RigidBody,
    limit: f32,
) -> Option<(f32, Vec3, f32)> {
    let (s, c) = fixed.yaw;
    let x = Vec3::new(c, 0., -s);
    let z = Vec3::new(s, 0., c);
    let mut enter = f32::NEG_INFINITY;
    let mut leave = f32::INFINITY;
    let mut face = Vec3::ZERO;
    let mut depth = f32::INFINITY;
    let mut nearest = Vec3::ZERO;
    for n in [Vec3::Y, Vec3::X, Vec3::Z, x, z] {
        let spans = Vec3::new(n.dot(x).abs(), n.y.abs(), n.dot(z).abs());
        let radius = half.dot(n.abs()) + fixed.half.dot(spans);
        let pos = offset.dot(n);
        let gap = radius - pos.abs();
        if gap < depth {
            nearest = n * pos.signum();
            depth = gap;
        }
        let speed = velocity.dot(n);
        if speed == 0. {
            if gap <= 0. {
                return None;
            }
            continue;
        }
        let start = (-radius - pos) / speed;
        let stop = (radius - pos) / speed;
        let first = start.min(stop);
        if first > enter {
            enter = first;
            face = -speed.signum() * n;
        }
        leave = leave.min(start.max(stop));
    }
    if depth > 0. {
        return Some((0., nearest, depth));
    }
    (enter >= 0. && enter <= limit && leave > enter).then_some((enter, face, 0.))
}

impl BoxState {
    fn half_x(&self) -> f32 {
        let (s, c) = self.body.yaw;
        self.body.half.x * c.abs() + self.body.half.z * s.abs()
    }
    fn min_x(&self, dt: f32) -> f32 {
        self.center.x - self.half_x() + (self.body.velocity.x * dt).min(0.)
    }
    fn max_x(&self, dt: f32) -> f32 {
        self.center.x + self.half_x() + (self.body.velocity.x * dt).max(0.)
    }
}

/// A reusable 60 Hz contact solver. The World owns all persistent body state.
/// Removing an entity also removes its collider and its velocity.
pub struct Physics {
    ground: f32,
    gravity: f32,
    step_height: f32,
    boxes: Vec<BoxState>,
    ramps: Vec<BoxState>,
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
            ramps: Vec::new(),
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
    #[cfg(feature = "character")]
    pub(crate) fn gravity_y(&self) -> f32 {
        -self.gravity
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
        self.ramps.clear();
        for (id, &body) in world.query::<RigidBody>() {
            let center = world.position(id).expect("live component");
            let mut state = BoxState {
                id,
                center,
                body,
                supported: false,
                riding: false,
            };
            if !body.is_fixed() {
                state.body.velocity.y -= self.gravity * DT;
            }
            if body.ramp.is_some() {
                self.ramps.push(state);
            }
            self.boxes.push(state);
        }
        let mut remaining = DT;
        // At each instant resolve all tied earliest impacts. Stop conservatively
        // rather than extrapolating through a wall during pathological pileups.
        for _ in 0..24 {
            let mut limit = remaining;
            if !self.ramps.is_empty() {
                for state in &mut self.boxes {
                    if state.body.is_fixed() || state.body.velocity.y > 0. {
                        continue;
                    }
                    if let Some((speed, end, y)) = self
                        .ramps
                        .iter()
                        .filter(|r| state.body.accepts(&r.body))
                        .filter_map(|r| state.follow(r))
                        .max_by(|a, b| a.0.total_cmp(&b.0))
                    {
                        state.center.y = y;
                        state.riding = true;
                        state.body.velocity.y = speed;
                        state.supported = true;
                        limit = limit.min(end);
                    }
                }
            }
            let dt = self.find_hits(limit);
            for state in &mut self.boxes {
                state.center += state.body.velocity * dt;
            }
            remaining -= dt;
            for i in 0..self.hits.len() {
                self.resolve(self.hits[i]);
            }
            if !self.ramps.is_empty() {
                for state in &mut self.boxes {
                    if state.riding {
                        state.riding = false;
                        state.body.velocity.y = 0.;
                    }
                }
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
                if (a.body.is_fixed() && b.body.is_fixed()) || !a.body.accepts(&b.body) {
                    continue;
                }
                let (ai, bi, a, b) = if a.body.is_fixed() {
                    (j, i, b, a)
                } else {
                    (i, j, a, b)
                };
                let offset = a.center - b.center;
                let velocity = a.body.velocity - b.body.velocity;
                let hit = if b.body.ramp.is_some() {
                    b.body.clip(offset, velocity, a.body.half, dt, true)
                } else if b.body.yaw != (0., 1.) {
                    sweep_oriented(offset, velocity, a.body.half, b.body, dt)
                } else {
                    sweep(offset, velocity, a.body.half + b.body.half, dt)
                };
                if let Some((time, normal, depth)) = hit {
                    // The top of a joining deck can round slightly above
                    // the very same crest computed from the slope.
                    if a.riding
                        && b.body.is_fixed()
                        && normal.y == 0.
                        && offset.y + velocity.y * time >= a.body.half.y + b.body.half.y - EPS
                    {
                        continue;
                    }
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
        // A walking contact keeps its commanded horizontal velocity. The
        // next sweep supplies the vertical component up or down the slope.
        if n.y > 0. && n.y < 1. && b.is_some_and(|b| b.body.ramp.is_some()) {
            let state = &mut self.boxes[hit.a];
            state.center.y += hit.depth / n.y;
            state.body.velocity.y = speed * bounce / n.y;
            state.supported = bounce == 0.;
            if speed >= SLEEP_SPEED {
                self.contacts.push(Contact {
                    body: a.id,
                    other: b.map(|b| b.id),
                    normal: n,
                    position: state.center - a.body.half * n.signum(),
                    speed,
                });
            }
            return;
        }
        // For a diagonal face, leave skin after contact. Tiny roundoff in
        // projected tangential velocity must not spend all remaining sweeps.
        let correction = if hit.depth > 0. || (n.x != 0. && n.z != 0.) {
            hit.depth + EPS
        } else {
            0.
        };
        let normal = speed * (1. + bounce);
        let mut impulse = n * normal;
        let friction = a.body.friction.max(b.map_or(0., |b| b.body.friction));
        if friction > 0. && normal > 0. {
            // Clamp to the impulse required to stop tangential slip. Using the
            // relative velocity keeps the two-body momentum transfer symmetric.
            let tangent = delta - n * delta.dot(n);
            let slip = tangent.length();
            if slip > 0. {
                impulse -= tangent * (friction * normal / slip).min(1.);
            }
        }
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
                let (s, c) = b.body.yaw;
                let extent = Vec3::new(
                    b.half_x(),
                    b.body.half.y,
                    s.abs() * b.body.half.x + c.abs() * b.body.half.z,
                );
                let lo = (a.center - a.body.half).max(b.center - extent);
                let hi = (a.center + a.body.half).min(b.center + extent);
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
                let top = body
                    .ramp
                    .map_or(body.half.y, |r| r.height(p - center, body.half));
                ground = ground.max(center.y + top);
            }
        }
        ground
    }

    fn ramps_under(&self, world: &World, from: Vec3, to: Vec3, floor: f32) -> bool {
        world.query::<RigidBody>().any(|(id, body)| {
            let Some(r) = body.ramp else { return false };
            let center = world.position(id).unwrap();
            let p = (from - center).abs();
            p.x <= body.half.x
                && p.z <= body.half.z
                && (floor - center.y - r.height(to - center, body.half)).abs() < EPS
                && (from.y - center.y - r.height(from - center, body.half)).abs() < EPS
        })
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
                if let Some(r) = body.ramp
                    && center.y + r.height(offset + velocity * time, body.half) <= reach + EPS
                {
                    continue;
                }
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
        let on_slope = standing
            && !jumped
            && target_floor < floor
            && physics.ramps_under(world, from, position, target_floor);
        let base = if on_slope {
            target_floor
        } else if standing {
            floor
        } else {
            from.y
        };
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
