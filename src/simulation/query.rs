use super::{Collider, Error, Handle, RigidBody, Simulation, Vec3};

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct RayHit {
    pub handle: Handle,
    pub distance: f32,
    pub point: Vec3,
    /// Outward unit normal, or zero if the origin lies strictly inside.
    pub normal: Vec3,
}

/// Common filters for spatial queries. By default every layer is visible,
/// sensors and triggers are skipped, and no individual handle is excluded.
#[derive(Debug, Clone, Copy)]
pub struct QueryFilter<'a> {
    pub mask: u32,
    pub include_sensors: bool,
    pub exclude: &'a [Handle],
}

impl Default for QueryFilter<'_> {
    fn default() -> Self {
        Self {
            mask: u32::MAX,
            include_sensors: false,
            exclude: &[],
        }
    }
}

impl QueryFilter<'_> {
    fn includes(&self, collider: &Collider) -> bool {
        self.mask & (1 << collider.query_layer) != 0
            && (self.include_sensors
                || !matches!(collider.kind, super::Kind::Sensor | super::Kind::Trigger))
            && !self.exclude.contains(&collider.handle)
    }
}

impl Collider {
    fn rotate(&self, v: Vec3, inverse: bool) -> Vec3 {
        let (sin, cos) = self.query_yaw;
        if (sin, cos) == (0., 1.) {
            return v;
        }
        let sin = if inverse { -sin } else { sin };
        Vec3::new(cos * v.x + sin * v.z, v.y, cos * v.z - sin * v.x)
    }

    fn overlaps(&self, p: Vec3, radius: f32) -> bool {
        use super::Kind;
        let half = self.size * 0.5;
        if self.kind == Kind::Character {
            // A capsule is the set of points within half.x of its spine.
            let extent = half.y - half.x;
            let spine = Vec3::Y * p.y.clamp(-extent, extent);
            return p.distance_squared(spine) <= (radius + half.x).powi(2);
        }
        let mut closest = p.clamp(-half, half);
        if self.kind.ramp().is_some() {
            // If the closest box point is cut away by the wedge, the
            // closest triangle point lies on its slope (including both ends).
            let (axis, sign) = match self.kind {
                Kind::RampPosX => (0, 1.),
                Kind::RampNegX => (0, -1.),
                Kind::RampPosZ => (2, 1.),
                Kind::RampNegZ => (2, -1.),
                _ => unreachable!(),
            };
            let (u, v) = (sign * half[axis], half.y);
            if closest.y * half[axis] > sign * closest[axis] * v {
                let t = ((u * p[axis] + v * p.y) / (u * u + v * v)).clamp(-1., 1.);
                closest[axis] = t * u;
                closest.y = t * v;
            }
        }
        p.distance_squared(closest) <= radius * radius
    }
}

impl Simulation {
    /// All solids intersecting the sphere, inclusive of touching, in handle order.
    pub fn overlap_sphere(&self, center: Vec3, radius: f32) -> Result<Vec<Handle>, Error> {
        self.overlap_sphere_filtered(center, radius, QueryFilter::default())
    }

    pub fn overlap_sphere_filtered(
        &self,
        center: Vec3,
        radius: f32,
        filter: QueryFilter<'_>,
    ) -> Result<Vec<Handle>, Error> {
        if !center.is_finite()
            || center.abs().max_element() > 1e12
            || !(radius > 0. && radius <= 1e12)
        {
            return Err(Error {
                code: "TIDE_INVALID_OVERLAP",
                tick: self.next_tick.saturating_sub(1),
                handle: None,
                help: "use a finite center and positive radius up to 1e12",
            });
        }
        let mut hits = Vec::new();
        for (entity, c) in self.world.query::<Collider>() {
            if filter.includes(c)
                && c.overlaps(
                    c.rotate(center - self.world.position(entity).unwrap(), true),
                    radius,
                )
            {
                hits.push(c.handle);
            }
        }
        hits.sort_unstable();
        Ok(hits)
    }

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
        self.raycast_with(
            origin,
            direction,
            max_distance,
            QueryFilter {
                include_sensors,
                exclude,
                ..Default::default()
            },
        )
    }

    pub fn raycast_with(
        &self,
        origin: Vec3,
        direction: Vec3,
        max_distance: f32,
        filter: QueryFilter<'_>,
    ) -> Result<Option<RayHit>, Error> {
        self.cast_filtered(origin, 0., direction, max_distance, filter)
    }

    /// Sweep a ball against the same committed colliders as raycast.
    /// Distance measures travel of the center. Point lies on the struck surface,
    /// except that an initial overlap returns the origin and a zero normal.
    #[cfg(feature = "character")]
    pub fn sweep_sphere(
        &self,
        origin: Vec3,
        radius: f32,
        direction: Vec3,
        max_distance: f32,
    ) -> Result<Option<RayHit>, Error> {
        self.sweep_sphere_filtered(origin, radius, direction, max_distance, false, &[])
    }

    #[cfg(feature = "character")]
    pub fn sweep_sphere_filtered(
        &self,
        origin: Vec3,
        radius: f32,
        direction: Vec3,
        max_distance: f32,
        include_sensors: bool,
        exclude: &[Handle],
    ) -> Result<Option<RayHit>, Error> {
        self.sweep_sphere_with(
            origin,
            radius,
            direction,
            max_distance,
            QueryFilter {
                include_sensors,
                exclude,
                ..Default::default()
            },
        )
    }

    #[cfg(feature = "character")]
    pub fn sweep_sphere_with(
        &self,
        origin: Vec3,
        radius: f32,
        direction: Vec3,
        max_distance: f32,
        filter: QueryFilter<'_>,
    ) -> Result<Option<RayHit>, Error> {
        if !(radius > 0. && radius <= 1e12) {
            return Err(Error {
                code: "TIDE_INVALID_RAY",
                tick: self.next_tick.saturating_sub(1),
                handle: None,
                help: "use a finite positive sweep radius up to 1e12",
            });
        }
        self.cast_filtered(origin, radius, direction, max_distance, filter)
    }

    pub(super) fn cast_filtered(
        &self,
        origin: Vec3,
        radius: f32,
        direction: Vec3,
        max_distance: f32,
        filter: QueryFilter<'_>,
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
            if !filter.includes(c) {
                continue;
            }
            let center = self.world.position(entity).unwrap();
            let limit = closest.map_or(max_distance, |hit| hit.distance);
            let start = c.rotate(origin - center, true);
            let local_direction = c.rotate(direction, true);
            let hit = match self.world.get::<RigidBody>(entity) {
                #[cfg(feature = "character")]
                _ if radius > 0. => {
                    super::character::sweep(c, start, radius, c.rotate(unit, true), limit)
                }
                Some(body) => body.cast_ray(start, local_direction, limit),
                #[cfg(feature = "character")]
                None if c.kind == super::Kind::Character => {
                    super::character::ray(c.size, start, unit, limit)
                }
                None => RigidBody::fixed(c.size).cast_ray(start, local_direction, limit),
            };
            if let Some((distance, normal)) = hit {
                if closest.is_some_and(|hit| hit.distance == distance && hit.handle < c.handle) {
                    continue;
                }
                let normal = c.rotate(normal, false);
                closest = Some(RayHit {
                    handle: c.handle,
                    distance,
                    normal,
                    point: origin + unit * distance - normal * radius,
                });
            }
        }
        Ok(closest)
    }
}
