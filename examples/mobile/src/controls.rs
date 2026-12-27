//! Finger coordinates are in physical pixels. A finger keeps its role while
//! crossing the middle of the screen. Pinching cancels the single-finger drag.
#[derive(Clone, Copy)]
struct Finger {
    id: u64,
    origin: [f32; 2],
    point: [f32; 2],
}

#[derive(Default)]
pub struct Controls {
    first: Option<Finger>,
    second: Option<Finger>,
    pub steering: [f32; 2],
}

#[derive(Debug, PartialEq)]
pub enum Gesture {
    None,
    Orbit(f32),
    Zoom(f32),
    Reset,
}

impl Controls {
    pub fn start(&mut self, id: u64, point: [f32; 2]) -> Gesture {
        let finger = Finger {
            id,
            origin: point,
            point,
        };
        if self.first.is_none() {
            self.first = Some(finger);
        } else if self.second.is_none() {
            self.second = Some(finger);
            self.steering = [0., 0.];
        } else {
            *self = Self::default();
            return Gesture::Reset;
        }
        Gesture::None
    }

    pub fn end(&mut self, id: u64) {
        // Invalidate both contacts when a pinch ends. The remaining finger
        // must lift and touch again before it can steer.
        if [self.first, self.second]
            .into_iter()
            .flatten()
            .any(|p| p.id == id)
        {
            *self = Self::default();
        }
    }

    pub fn drag(&mut self, id: u64, point: [f32; 2], size: [f32; 2]) -> Gesture {
        let Some(first) = &mut self.first else {
            return Gesture::None;
        };
        let [w, h] = size;
        if w <= 0. || h <= 0. {
            *self = Self::default();
            return Gesture::None;
        }
        if let Some(second) = &mut self.second {
            let distance = |a: Finger, b: Finger| {
                (a.point[0] - b.point[0])
                    .hypot(a.point[1] - b.point[1])
                    .max(1.)
            };
            let previous = distance(*first, *second);
            if id == first.id {
                first.point = point;
            } else if id == second.id {
                second.point = point;
            } else {
                return Gesture::None;
            }
            return Gesture::Zoom(distance(*first, *second) / previous);
        }
        if id != first.id {
            return Gesture::None;
        }
        let x_delta = point[0] - first.point[0];
        first.point = point;
        if first.origin[0] >= 0.5 * w {
            return Gesture::Orbit(-x_delta / w * std::f32::consts::TAU);
        }
        let x = point[0] - first.origin[0];
        let y = point[1] - first.origin[1];
        let radius = x.hypot(y);
        self.steering = if radius >= 0.02 * w.min(h) {
            [x / radius, y / radius]
        } else {
            [0., 0.]
        };
        Gesture::None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const SIZE: [f32; 2] = [400., 800.];

    #[test]
    fn steering_has_a_dead_zone_and_keeps_its_role() {
        let mut c = Controls::default();
        c.start(10, [120., 340.]);
        c.drag(10, [121., 344.], SIZE);
        assert_eq!(c.steering, [0., 0.]);
        c.drag(10, [300., 340.], SIZE);
        assert_eq!(c.steering, [1., 0.]);
        c.end(11);
        assert_eq!(c.steering, [1., 0.]);
        c.end(10);
        assert_eq!(c.steering, [0., 0.]);
    }

    #[test]
    fn pinch_cancels_motion_until_a_new_touch() {
        let mut c = Controls::default();
        c.start(1, [100., 400.]);
        c.drag(1, [120., 400.], SIZE);
        c.start(2, [200., 400.]);
        assert_eq!(c.steering, [0., 0.]);
        assert_eq!(c.drag(2, [280., 400.], SIZE), Gesture::Zoom(2.));
        assert_eq!(c.drag(1, [200., 400.], SIZE), Gesture::Zoom(0.5));
        c.end(1);
        assert_eq!(c.drag(2, [320., 400.], SIZE), Gesture::None);
        assert_eq!(c.steering, [0., 0.]);
    }

    #[test]
    fn orbit_reset_and_late_input_after_rotation() {
        let mut c = Controls::default();
        c.start(1, [280., 400.]);
        assert_eq!(
            c.drag(1, [80., 400.], SIZE),
            Gesture::Orbit(std::f32::consts::PI)
        );
        c.start(2, [200., 400.]);
        assert_eq!(c.start(3, [210., 400.]), Gesture::Reset);
        assert_eq!(c.drag(1, [40., 60.], SIZE), Gesture::None);
        c.start(5, [50., 100.]);
        c.drag(5, [50., 220.], SIZE);
        c.drag(5, [50., 230.], [0., 0.]);
        c.drag(5, [50., 230.], [800., 400.]);
        assert_eq!(c.steering, [0., 0.]);
    }
}
