//! Only the capsule sweeps and spatial queries use Rapier. The ECS remains the
//! owner of every pose, velocity and support. No second rigid-body step runs.
use super::{Body, Event, Handle, Kind, Motor, Simulation, Vec3};
use crate::world::HZ;
use rapier3d::{
    control::{CharacterLength, KinematicCharacterController},
    geometry::{Group, InteractionGroups, InteractionTestMode},
    parry::{
        bounding_volume::BoundingVolume,
        partitioning::Bvh,
        query::{DefaultQueryDispatcher, ShapeCastOptions, cast_shapes, contact},
        shape::{Ball, Capsule, Cuboid, Shape},
    },
    prelude::{
        ColliderBuilder, ColliderHandle, ColliderSet, Pose, QueryPipeline, Ray, RayCast,
        RigidBodySet, Vector,
    },
};

const DT: f32 = 1. / HZ;
const WALKABLE: f32 = std::f32::consts::FRAC_1_SQRT_2;

fn vector(v: Vec3) -> Vector {
    Vector::from_array(v.to_array())
}
fn world(v: Vector) -> Vec3 {
    Vec3::from_array(v.to_array())
}
fn capsule(size: Vec3) -> Capsule {
    Capsule::new_y((size.y - size.x) * 0.5, size.x * 0.5)
}

pub(super) fn ray(size: Vec3, start: Vec3, direction: Vec3, limit: f32) -> Option<(f32, Vec3)> {
    let ray = Ray::new(vector(start), vector(direction));
    let hit = capsule(size).cast_local_ray_and_get_normal(&ray, limit, true)?;
    Some((hit.time_of_impact, world(hit.normal)))
}

/// Sweep in collider-local space. An expanded box bounds a rounded box,
/// but its square edges are not part of the surface a ball can hit.
pub(super) fn sweep(
    collider: &super::Collider,
    start: Vec3,
    radius: f32,
    unit: Vec3,
    limit: f32,
) -> Option<(f32, Vec3)> {
    let ray = Ray::new(vector(start), vector(unit));
    let half = vector(collider.size) * 0.5;
    let bounds = Cuboid::new(half + Vector::splat(radius));
    let entry = bounds.cast_local_ray_and_get_normal(&ray, limit, true)?;

    if collider.kind == Kind::Character {
        let mut target = capsule(collider.size);
        target.radius += radius;
        let hit = target.cast_local_ray_and_get_normal(&ray, limit, true)?;
        return Some((hit.time_of_impact, world(hit.normal)));
    }
    if collider.kind.ramp().is_some() {
        // Use the same closed prism as the controller, including the toe and crest.
        let target = solid(collider.kind, collider.size).build();
        let hit = cast_shapes(
            &Pose::IDENTITY,
            Vector::ZERO,
            target.shape(),
            &Pose::from_translation(ray.origin),
            ray.dir,
            &Ball::new(radius),
            ShapeCastOptions::with_max_time_of_impact(limit),
        )
        .ok()??;
        let n = if hit.time_of_impact == 0. {
            Vec3::ZERO
        } else {
            world(hit.normal1)
        };
        return Some((hit.time_of_impact, n));
    }

    if entry.time_of_impact == 0. {
        let offset = ray.origin - ray.origin.clamp(-half, half);
        if offset.length_squared() <= radius * radius {
            return Some((0., Vec3::ZERO));
        }
    } else {
        // The first hit on a flat face is exact. Only near an edge do we
        // need to test the twelve rounded segments and their spherical caps.
        let center = ray.point_at(entry.time_of_impact);
        let tangent = center - center * entry.normal.abs();
        if tangent.abs().cmple(half).all() {
            return Some((entry.time_of_impact, world(entry.normal)));
        }
    }
    let mut nearest = None;
    let mut max = limit;
    for axis in 0..3 {
        let mut end = half;
        for sign_a in [-1., 1.] {
            for sign_b in [-1., 1.] {
                let (a, b) = ((axis + 1) % 3, (axis + 2) % 3);
                end[a] = half[a] * sign_a;
                end[b] = half[b] * sign_b;
                let mut begin = end;
                begin[axis] = -half[axis];
                if let Some(hit) =
                    Capsule::new(begin, end, radius).cast_local_ray_and_get_normal(&ray, max, true)
                {
                    max = hit.time_of_impact;
                    nearest = Some((max, world(hit.normal)));
                }
            }
        }
    }
    nearest
}

// Only called after the original swept AABB test. Resolve the actual round
// corner of a capsule against the sensor rather than its bounding box.
pub(super) fn sensor_contact(actor: &Body, sensor: &Body, start: Vec3, end: Vec3) -> (bool, bool) {
    let shape = capsule(actor.size);
    let half = sensor.size * 0.5;
    let extent = half + Vec3::Y * shape.segment.b.y;
    let overlap = |p: Vec3| {
        (p.abs() - extent).max(Vec3::ZERO).length_squared() <= shape.radius * shape.radius
    };
    let inside = overlap(end);
    let crossed = inside
        || overlap(start)
        || (start != end
            && cast_shapes(
                &Pose::from_translation(vector(start)),
                vector(end - start),
                &shape,
                &Pose::IDENTITY,
                Vector::ZERO,
                &Cuboid::new(vector(half)),
                ShapeCastOptions::with_max_time_of_impact(1.),
            )
            .is_ok_and(|hit| hit.is_some()));
    (inside, crossed)
}

// Six corners of the same triangular prism used by RigidBody::ramp. Specify
// the topology so the result does not depend on a numerical hull fit.
fn solid(kind: Kind, size: Vec3) -> ColliderBuilder {
    let half = vector(size) * 0.5;
    let uphill = match kind {
        Kind::RampPosX => Vector::X,
        Kind::RampNegX => Vector::NEG_X,
        Kind::RampPosZ => Vector::Z,
        Kind::RampNegZ => Vector::NEG_Z,
        _ => return ColliderBuilder::cuboid(half.x, half.y, half.z),
    };
    let u = uphill * half;
    let v = Vector::Y * half;
    let w = uphill.cross(Vector::Y) * half;
    ColliderBuilder::convex_mesh(
        vec![
            -u - v - w,
            u - v - w,
            u + v - w,
            -u - v + w,
            u - v + w,
            u + v + w,
        ],
        &[
            [0, 2, 1],
            [3, 4, 5],
            [0, 1, 3],
            [1, 4, 3],
            [1, 2, 5],
            [1, 5, 4],
            [0, 5, 2],
            [0, 3, 5],
        ],
    )
    .expect("closed six-vertex wedge")
}

// Query-only colliders follow the post-step poses of the original solver.
// Rebuild when the sorted handle set changes, otherwise refit only moved leaves.
#[derive(Default)]
pub(super) struct Solids {
    handles: Vec<(Handle, ColliderHandle, super::ContactSettings)>,
    colliders: ColliderSet,
    tree: Bvh,
    bodies: RigidBodySet,
}

fn groups(actor: &Body) -> InteractionGroups {
    InteractionGroups::new(
        Group::from_bits_retain(1 << actor.contact.layer),
        Group::from_bits_retain(actor.contact.mask),
        InteractionTestMode::And,
    )
}

impl Solids {
    fn sync(&mut self, bodies: &[Body]) {
        let solids = bodies
            .iter()
            .filter(|body| !matches!(body.kind, Kind::Character | Kind::Sensor | Kind::Trigger));
        if !solids
            .clone()
            .map(|b| (b.handle, b.contact))
            .eq(self.handles.iter().map(|h| (h.0, h.2)))
        {
            *self = Self::default();
            for body in solids {
                let id = self.colliders.insert(
                    solid(body.kind, body.size)
                        .collision_groups(groups(body))
                        .rotation(Vector::Y * body.contact.yaw)
                        .translation(vector(body.position)),
                );
                self.handles.push((body.handle, id, body.contact));
                self.tree
                    .insert(self.colliders[id].compute_aabb(), id.into_raw_parts().0);
            }
        } else {
            for (body, &(_, id, _)) in solids.zip(&self.handles) {
                let next = vector(body.position);
                if self.colliders[id].translation() != next {
                    self.colliders[id].set_translation(next);
                    let index = id.into_raw_parts().0;
                    self.tree.remove(index);
                    self.tree.insert(self.colliders[id].compute_aabb(), index);
                }
            }
        }
    }

    fn queries(&self, groups: InteractionGroups) -> QueryPipeline<'_> {
        QueryPipeline {
            dispatcher: &DefaultQueryDispatcher,
            bvh: &self.tree,
            bodies: &self.bodies,
            colliders: &self.colliders,
            filter: groups.into(),
        }
    }

    // Standalone colliders are inserted in order and never individually removed.
    fn handle(&self, id: ColliderHandle) -> Handle {
        self.handles[id.into_raw_parts().0 as usize].0
    }

    // The controller's grounded flag also includes steep normals and a 5 cm
    // prediction margin. Identify the actual walkable support at the final pose.
    fn support(
        &self,
        shape: &Capsule,
        pose: &Pose,
        gap: f32,
        groups: InteractionGroups,
    ) -> Option<Handle> {
        let bounds = shape.compute_aabb(pose).loosened(gap);
        self.queries(groups)
            .intersect_aabb_conservative(bounds)
            .filter_map(|(id, other)| {
                let hit = contact(pose, shape, other.position(), other.shape(), gap).ok()??;
                (hit.normal2.y >= WALKABLE && hit.dist <= gap).then(|| (hit.dist, self.handle(id)))
            })
            .min_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)))
            .map(|(_, handle)| handle)
    }

    // Rapier’s automatic step pushes a capsule up and down in the same
    // sweep. On short fixed steps the round foot may slide all the way back
    // off the edge. Instead sweep up, forward by only the requested distance,
    // then down onto the tread. Never substitute an untested teleport.
    fn stair(
        &self,
        shape: &Capsule,
        start: Pose,
        obstacle: ColliderHandle,
        stride: Vector,
        offset: f32,
        groups: InteractionGroups,
    ) -> Option<Pose> {
        let collider = &self.colliders[obstacle];
        let top = collider.translation().y + collider.shape().as_cuboid()?.half_extents.y;
        let half_height = shape.segment.b.y + shape.radius;
        let rise = top - (start.translation.y - half_height);
        if rise <= 0. || rise > 0.4 * half_height {
            return None;
        }
        let lift = rise + 2. * offset;
        let queries = self.queries(groups);
        let cast = |pos: &Pose, direction, range| {
            queries.cast_shape(
                pos,
                direction,
                shape,
                ShapeCastOptions {
                    target_distance: offset,
                    stop_at_penetration: false,
                    max_time_of_impact: range,
                    ..Default::default()
                },
            )
        };
        let mut pose = start;
        if cast(&pose, Vector::Y, lift).is_some() {
            return None;
        }
        pose.translation.y += lift;
        if cast(&pose, stride.try_normalize()?, stride.length()).is_some() {
            return None;
        }
        pose.translation += stride;
        let (id, hit) = cast(&pose, -Vector::Y, lift)?;
        if id != obstacle || hit.normal1.y <= 0. {
            return None;
        }
        pose.translation.y -= hit.time_of_impact;
        Some(pose)
    }

    fn move_character(
        &self,
        actor: &mut Body,
        previous: Option<Handle>,
        carry: Vec3,
        events: &mut Vec<Event>,
    ) -> Option<Handle> {
        let shape = capsule(actor.size);
        let mut pose = Pose::from_translation(vector(actor.position));
        let interaction = groups(actor);
        let mut queries = self.queries(interaction);
        let offset = actor.size.x * 0.005;
        let controller = KinematicCharacterController {
            offset: CharacterLength::Absolute(offset),
            snap_to_ground: None,
            ..Default::default()
        };
        // Sweep transport separately. The platform has already reached its
        // target so it must not obstruct its own rider on an upward move.
        let previous_id = previous.and_then(|support| {
            self.handles
                .binary_search_by_key(&support, |h| h.0)
                .ok()
                .map(|index| self.handles[index].1)
        });
        if carry != Vec3::ZERO {
            queries.filter.exclude_collider = previous_id;
            let movement =
                controller.move_shape(DT, &queries, &shape, &pose, vector(carry), |hit| {
                    if -hit.hit.normal1.dot(vector(carry)) * HZ >= 0.5 {
                        events.push(Event::Contact(actor.handle, self.handle(hit.handle)));
                    }
                });
            pose.translation += movement.translation;
            queries.filter.exclude_collider = None;
        }
        let mut desired = vector(actor.velocity);
        // A capsule spawned exactly flush with a flat surface can produce
        // ambiguous zero-time hits. Restore the controller's skin on that
        // face before sweeping, without lifting the capsule at a rounded edge.
        if let Some(id) = previous_id {
            let ground = &self.colliders[id];
            if let Some(cuboid) = ground.shape().as_cuboid() {
                let delta = ground
                    .position()
                    .inverse_transform_point(pose.translation)
                    .abs();
                let surface = ground.translation().y + cuboid.half_extents.y + actor.size.y * 0.5;
                if delta.x <= cuboid.half_extents.x
                    && delta.z <= cuboid.half_extents.z
                    && (pose.translation.y - surface).abs() <= 2. * offset
                {
                    pose.translation.y = surface + offset;
                    // The planned movement is tangent to this face. Ignore it
                    // for the lateral cast, then include it in the floor probe.
                    queries.filter.exclude_collider = Some(id);
                    desired.y = 0.;
                }
            }
        }
        let mut ledge = None;
        let movement = controller.move_shape(DT, &queries, &shape, &pose, desired * DT, |hit| {
            let n = hit.hit.normal1;
            if -n.dot(desired) >= 0.5 {
                events.push(Event::Contact(actor.handle, self.handle(hit.handle)));
            }
            if n.y < -WALKABLE && actor.velocity.y > 0. {
                actor.velocity.y = 0.;
            }
            if n.y >= 0. && n.y < WALKABLE && ledge.is_none() {
                ledge = Some(hit.handle);
            }
            if n.y.abs() < 0.01 {
                let wall = Vec3::new(n.x, 0., n.z).normalize();
                actor.velocity -= wall * actor.velocity.dot(wall).min(0.);
            }
        });
        queries.filter.exclude_collider = None;
        if let (Some(_), Some(obstacle)) = (previous, ledge)
            && let Some(step) = self.stair(
                &shape,
                pose,
                obstacle,
                desired.with_y(0.) * DT,
                offset,
                interaction,
            )
        {
            actor.position = world(step.translation);
            actor.velocity = world(desired);
            return Some(self.handle(obstacle));
        }
        pose.translation += movement.translation;
        actor.position = world(pose.translation);
        if actor.velocity.y > 0. {
            return None;
        }
        // Sweep again after horizontal motion, even if the controller's
        // tangent projection gave the resulting displacement a positive Y.
        if previous.is_some()
            && let Some((id, hit)) = queries.cast_shape(
                &pose,
                -Vector::Y,
                &shape,
                ShapeCastOptions {
                    target_distance: offset,
                    stop_at_penetration: false,
                    max_time_of_impact: actor.size.y * 0.08,
                    ..Default::default()
                },
            )
            && hit.normal1.y >= WALKABLE
        {
            actor.position.y -= hit.time_of_impact;
            return Some(self.handle(id));
        }
        self.support(&shape, &pose, offset * 2., interaction)
    }
}

impl Simulation {
    pub(super) fn advance_characters(
        &mut self,
        tick: u32,
        bodies: &mut [Body],
        events: &mut Vec<Event>,
    ) {
        if self.world.query::<Motor>().len() == 0 {
            if !self.solids.handles.is_empty() {
                self.solids = Solids::default();
            }
            return;
        }
        self.solids.sync(bodies);
        for index in 0..bodies.len() {
            let mut actor = bodies[index];
            if actor.kind != Kind::Character {
                continue;
            }
            let entity = self.slots[&actor.handle.slot].live.unwrap();
            let motor = self.world.get_mut::<Motor>(entity).unwrap();
            if tick == 0 {
                let pose = Pose::from_translation(vector(actor.position));
                motor.support = self.solids.support(
                    &capsule(actor.size),
                    &pose,
                    actor.size.x * 0.01,
                    groups(&actor),
                );
                continue;
            }
            let previous = motor
                .support
                .filter(|_| actor.velocity.y <= 0.)
                .and_then(|handle| {
                    bodies
                        .binary_search_by_key(&handle, |b| b.handle)
                        .ok()
                        .map(|i| bodies[i])
                        .filter(|other| actor.contact.accepts(&other.contact))
                });
            let carry = previous
                .filter(|b| b.kind == Kind::Kinematic)
                .map_or(Vec3::ZERO, |b| b.velocity * DT);
            actor.velocity.y += self.physics.gravity_y() * DT;
            motor.support =
                self.solids
                    .move_character(&mut actor, previous.map(|b| b.handle), carry, events);
            if motor.support.is_some() {
                actor.velocity.y = 0.;
            }
            motor.velocity = actor.velocity;
            self.world.teleport(entity, actor.position);
            bodies[index] = actor;
        }
    }
}

#[cfg(test)]
mod tests;
