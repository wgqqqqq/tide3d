use super::{BoxState, EPS, RigidBody, Vec3};

/// World direction in which a solid wedge rises from its base to full height.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Ramp {
    PosX,
    NegX,
    PosZ,
    NegZ,
}

impl Ramp {
    fn axis(self) -> usize {
        match self {
            Self::PosX | Self::NegX => 0,
            Self::PosZ | Self::NegZ => 2,
        }
    }

    fn sign(self) -> f32 {
        match self {
            Self::PosX | Self::PosZ => 1.,
            Self::NegX | Self::NegZ => -1.,
        }
    }

    fn normal(self, half: Vec3) -> Vec3 {
        let mut n = Vec3::Y * half[self.axis()];
        n[self.axis()] = -self.sign() * half.y;
        n.normalize()
    }

    pub(super) fn height(self, local: Vec3, half: Vec3) -> f32 {
        (self.sign() * local[self.axis()] / half[self.axis()]).clamp(-1., 1.) * half.y
    }
}

impl RigidBody {
    /// Static triangular prism inscribed in a box of the given full size.
    /// The origin is the bounding box center, not the center of mass.
    pub fn ramp(size: Vec3, uphill: Ramp) -> Self {
        let body = Self::fixed(size);
        assert!(uphill.normal(body.half).is_finite());
        Self {
            ramp: Some(uphill),
            ..body
        }
    }

    /// Cast a unit-speed ray in collider-local coordinates. The first value
    /// is distance, the second the outward unit normal. Inside starts hit at
    /// zero distance with zero normal.
    pub fn cast_ray(&self, origin: Vec3, direction: Vec3, limit: f32) -> Option<(f32, Vec3)> {
        let direction = direction.try_normalize()?;
        if !origin.is_finite() || !(0. ..=f32::MAX).contains(&limit) {
            return None;
        }
        self.clip(origin, direction, Vec3::ZERO, limit, false)
            .map(|(time, normal, _)| (time, normal))
    }

    // Intersect face half-spaces. Expanding a wedge by an axis-aligned
    // moving box retains its slope and adds a short flat cap at the crest.
    pub(super) fn clip(
        &self,
        p: Vec3,
        v: Vec3,
        half: Vec3,
        limit: f32,
        solid: bool,
    ) -> Option<(f32, Vec3, f32)> {
        let mut enter = f32::NEG_INFINITY;
        let mut exit = f32::INFINITY;
        let mut face = Vec3::ZERO;
        let mut depth = f32::INFINITY;
        let mut nearest = Vec3::ZERO;
        let slope = self.ramp.map(|r| r.normal(self.half));
        for n in slope.into_iter().chain([
            Vec3::Y,
            Vec3::NEG_Y,
            Vec3::X,
            Vec3::NEG_X,
            Vec3::Z,
            Vec3::NEG_Z,
        ]) {
            let bound = if Some(n) == slope {
                0.
            } else {
                self.half.dot(n.abs())
            };
            let gap = bound + half.dot(n.abs()) - p.dot(n);
            let speed = v.dot(n);
            if gap < depth {
                depth = gap;
                nearest = n;
            }
            if speed == 0. || (solid && Some(n) == slope && speed.abs() < EPS) {
                if gap < 0. || (solid && gap <= EPS) {
                    return None;
                }
            } else if speed < 0. {
                let time = gap / speed;
                if time > enter {
                    enter = time;
                    face = n;
                }
            } else {
                exit = exit.min(gap / speed);
            }
        }
        if depth >= 0. {
            if !solid {
                return Some((0., if depth > 0. { Vec3::ZERO } else { nearest }, 0.));
            }
            if depth > EPS || (nearest.dot(v) < 0. && exit > 0.) {
                return Some((0., nearest, depth));
            }
            return None;
        }
        // At the toe the expanded end face and the slope meet. Prefer
        // the slope if roundoff moves the intersection to the end face.
        if solid
            && let Some(n) = slope
            && face.y == 0.
            && face.dot(n) > 0.
            && (p.y + v.y * enter - (half.y - self.half.y)).abs() <= EPS
        {
            face = n;
        }
        (enter >= 0. && enter <= limit && if solid { enter < exit } else { enter <= exit })
            .then_some((enter, face, 0.))
    }
}

impl BoxState {
    // Travel along the upper envelope of the wedge while supported. Split
    // exactly at the crest or an edge so a runner never launches off a ramp.
    // This velocity is only for the sweep; impulses and jumps stay independent.
    pub(super) fn follow(&self, wedge: &Self) -> Option<(f32, f32, f32)> {
        let r = wedge.body.ramp?;
        let i = r.axis();
        let side = 2 - i;
        let p = self.center - wedge.center;
        let v = self.body.velocity;
        let h = wedge.body.half;
        let extent = self.body.half + h;
        let u = r.sign() * p[i] + self.body.half[i];
        let speed = v[i] * r.sign();
        // A fast runner may start on the upper deck outside the wedge,
        // cross the entire cap and descend during the same tick.
        let approaching = u > h[i] && speed < 0. && self.supported;
        if p[side].abs() > extent[side] || (p[i].abs() > extent[i] + EPS && !approaching) {
            return None;
        }
        let y = if u >= h[i] - EPS {
            extent.y
        } else {
            self.body.half.y + h.y * (u / h[i]).max(-1.)
        };
        if (p.y - y).abs() > 3. * EPS {
            return None;
        }
        let mut end = f32::INFINITY;
        if v[side] != 0. {
            end = (extent[side] - p[side] * v[side].signum()) / v[side].abs();
            if end <= 0. {
                return None;
            }
        }
        let slope = if speed > 0. && u < h[i] - EPS {
            end = end.min((h[i] - u) / speed);
            true
        } else if speed >= 0. {
            false
        } else if u > h[i] + EPS {
            end = end.min((h[i] - u) / speed);
            false
        } else if u > -h[i] + EPS {
            end = end.min((-h[i] - u) / speed);
            true
        } else {
            return None;
        };
        Some((
            if slope { speed * (h.y / h[i]) } else { 0. },
            end,
            wedge.center.y + y,
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        gameplay::{Action, Character, Input, Physics},
        world::{Shape, World},
    };

    #[test]
    fn character_follows_incline_downhill_and_stops_at_high_end() {
        let mut world = World::new([-10.; 2], [10.; 2]);
        let physics = Physics::new();
        let wedge = physics.add(
            &mut world,
            Vec3::Y,
            RigidBody::ramp(Vec3::new(4., 2., 4.), Ramp::PosX),
        );
        let actor = world.spawn(Vec3::NEG_X * 2.5, Shape::Actor);
        let mut walker = Character::new(actor);
        let mut input = Input::default();
        for right in [true, false] {
            input.set(Action::Right, right);
            input.set(Action::Left, !right);
            for _ in 0..if right { 50 } else { 75 } {
                let m = walker.step_on(&mut world, &input, &physics).unwrap();
                assert_eq!(m.blocked_by, None);
                let expected = (m.position.x * 0.5 + 1.).max(0.);
                assert!((m.position.y - expected).abs() < EPS, "{:?}", m.position);
            }
        }
        assert!(world.position(actor).unwrap().x < -2.);
        world.teleport(actor, Vec3::X * 2.5);
        for _ in 0..20 {
            walker.step_on(&mut world, &input, &physics).unwrap();
        }
        let m = walker.step_on(&mut world, &input, &physics).unwrap();
        assert_eq!(m.blocked_by, Some(wedge));
    }
}
