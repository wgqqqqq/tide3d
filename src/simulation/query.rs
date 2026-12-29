use super::{Collider, Error, Handle, RigidBody, Simulation, Vec3};

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct RayHit {
    pub handle: Handle,
    pub distance: f32,
    pub point: Vec3,
    /// Outward unit normal, or zero if the origin lies strictly inside.
    pub normal: Vec3,
}

impl Simulation {
    /// Query the latest committed tick without advancing the simulation.
    /// Direction need not be normalized. Equal distances prefer the lowest handle.
    pub fn raycast(
        &self,
        origin: Vec3,
        direction: Vec3,
        max_distance: f32,
    ) -> Result<Option<RayHit>, Error> {
        self.raycast_filtered(origin, direction, max_distance, false, &[])
    }

    pub fn raycast_filtered(
        &self,
        origin: Vec3,
        direction: Vec3,
        max_distance: f32,
        include_sensors: bool,
        exclude: &[Handle],
    ) -> Result<Option<RayHit>, Error> {
        let invalid = Error {
            code: "TIDE_INVALID_RAY",
            tick: self.next_tick.saturating_sub(1),
            handle: None,
            help: "use a finite origin, nonzero direction and nonnegative range up to 1e12",
        };
        if !(0. ..=1e12).contains(&max_distance)
            || !origin.is_finite()
            || origin.abs().max_element() > 1e12
            || !direction.is_finite()
            || direction.abs().max_element() > 1e12
        {
            return Err(invalid);
        }
        let unit = direction.try_normalize().ok_or(invalid)?;
        let mut closest: Option<RayHit> = None;
        for (entity, c) in self.world.query::<Collider>() {
            if exclude.contains(&c.handle) {
                continue;
            }
            let center = self.world.position(entity).unwrap();
            let limit = closest.map_or(max_distance, |hit| hit.distance);
            let start = origin - center;
            let hit = match self.world.get::<RigidBody>(entity) {
                Some(body) => body.cast_ray(start, direction, limit),
                #[cfg(feature = "character")]
                None if c.kind == super::Kind::Character => {
                    super::character::ray(c.size, start, unit, limit)
                }
                None if include_sensors => {
                    RigidBody::fixed(c.size).cast_ray(start, direction, limit)
                }
                None => continue,
            };
            if let Some((distance, normal)) = hit {
                if closest.is_some_and(|hit| hit.distance == distance && hit.handle < c.handle) {
                    continue;
                }
                closest = Some(RayHit {
                    handle: c.handle,
                    distance,
                    normal,
                    point: origin + unit * distance,
                });
            }
        }
        Ok(closest)
    }
}
