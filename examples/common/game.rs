//! Lighthouse Island simulation shared by the desktop and WebGPU hosts.
//! Hosts pass screen-space input and elapsed seconds. No window or clock lives here.
use crate::common;
use tide3d::{Camera, Instance, Mat4, NodeId, Quat, Scene, Vec3};

const HZ: f32 = 60.;
const SPEED: f32 = 3.2;
const MAX_FRAME_SECONDS: f32 = 0.1;

pub struct Island {
    scene: Scene,
    boat: NodeId,
    start: Mat4,
    yaw: f32,
    zoom: f32,
    docked: bool,
    pending_ticks: f64,
}

impl Island {
    pub fn new() -> Self {
        let scene = common::island();
        let boat = scene.find("Sailboat").expect("Sailboat group");
        let start = scene.local(boat);
        Self {
            scene,
            boat,
            start,
            yaw: 0.,
            zoom: 1.,
            docked: false,
            pending_ticks: 0.,
        }
    }

    pub fn reset(&mut self) {
        self.scene.set_local(self.boat, self.start);
        self.yaw = 0.;
        self.zoom = 1.;
        self.docked = false;
        self.pending_ticks = 0.;
    }

    pub fn orbit(&mut self, radians: f32) {
        if radians.is_finite() {
            self.yaw = (self.yaw + radians) % std::f32::consts::TAU;
        }
    }

    pub fn zoom_by(&mut self, factor: f32) {
        if factor.is_finite() && factor > 0. {
            self.zoom = (self.zoom * factor).clamp(0.65, 2.2);
        }
    }

    pub fn camera(&self) -> Camera {
        common::camera(self.yaw, self.zoom)
    }

    pub fn instances(&mut self) -> &[Instance] {
        self.scene.instances()
    }

    pub fn docked(&self) -> bool {
        self.docked
    }

    /// Column-major transform of the sailboat group in the island fixture.
    pub fn boat_matrix(&self) -> [f32; 16] {
        self.scene.local(self.boat).to_cols_array()
    }

    /// Positive X is screen right, positive Z is screen down. Cap catch-up to
    /// six ticks so returning from a suspended tab cannot teleport the boat.
    pub fn advance(&mut self, seconds: f32, x: f32, z: f32) {
        let input = Vec3::new(x, 0., z).normalize_or_zero();
        if self.docked || input == Vec3::ZERO {
            self.pending_ticks = 0.;
            return;
        }
        if !seconds.is_finite() || seconds <= 0. {
            return;
        }

        self.pending_ticks += f64::from(seconds.min(MAX_FRAME_SECONDS)) * f64::from(HZ);
        // A 50 Hz host, for example, sends 0.02_f32 just below 20 ms.
        // Allow 1/10000 of a tick at boundaries and retain the rounding error.
        let steps = (self.pending_ticks + 1e-4).floor() as u32;
        self.pending_ticks -= f64::from(steps);
        let camera = self.camera();
        let forward = camera.eye - camera.target;
        let angle = forward.x.atan2(forward.z);
        let velocity = Quat::from_rotation_y(angle) * input;
        for _ in 0..steps {
            self.tick(velocity);
            if self.docked {
                break;
            }
        }
    }

    /// The island has an approximate elliptical boundary. Small offshore
    /// rocks are decorative. Docking snaps the boat alongside the pier.
    fn tick(&mut self, velocity: Vec3) {
        let position = self.scene.local(self.boat).w_axis.truncate();
        let mut next = position + velocity * (SPEED / HZ);
        next.x = next.x.clamp(-7.5, 7.5);
        next.z = next.z.clamp(-6.5, 7.25);
        let radius = ((next.x + 0.75) / 5.9).powi(2) + ((next.z + 0.85) / 4.65).powi(2);
        if radius < 1. {
            return;
        }
        let mut heading = (-velocity.z).atan2(velocity.x);
        if (next.x + 1.8).hypot(next.z - 6.1) < 2.05 {
            self.docked = true;
            next = Vec3::new(-0.42, 0.03, 5.92);
            heading = std::f32::consts::FRAC_PI_2;
        }
        self.scene.set_local(
            self.boat,
            Mat4::from_rotation_translation(Quat::from_rotation_y(heading), next),
        );
    }

    /// Replay the same steering trace on every host. Finish in open water so
    /// the final matrix reflects integrated movement, including diagonal input.
    pub fn replay(&mut self) {
        self.reset();
        let mut tick = 0;
        while !self.replay_frame(tick) {
            tick += 1;
        }
    }

    /// After reset, call with consecutive zero-based ticks at 60 Hz.
    /// Returns true on the last tick. Further calls leave the boat at rest.
    pub fn replay_frame(&mut self, tick: u32) -> bool {
        // Each row is (exclusive end tick, screen X, screen Z).
        const TRACE: [(u32, f32, f32); 4] = [
            (36, 0., 1.),
            (102, -1., 0.),
            (126, -1., -1.),
            (156, -1., 0.),
        ];
        let Some(&(_, x, z)) = TRACE.iter().find(|&&(end, _, _)| tick < end) else {
            return true;
        };
        self.advance(1. / HZ, x, z);
        tick + 1 == TRACE[TRACE.len() - 1].0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dock_and_reset() {
        let mut island = Island::new();
        let original = island.instances().to_vec();
        let camera = island.camera();
        // Align input with the world axes, sail south and approach from the east.
        island.orbit(-16_f32.atan2(28.));
        island.zoom_by(1.5);
        for _ in 0..65 {
            island.advance(1. / HZ, 0., 1.);
        }
        for _ in 0..150 {
            island.advance(1. / HZ, -1., 0.);
        }
        assert!(island.docked());
        let docked = island.boat_matrix();
        island.advance(0.1, 1., 0.);
        assert_eq!(island.boat_matrix(), docked);
        island.reset();
        assert!(!island.docked());
        assert_eq!(island.instances(), original);
        assert_eq!(island.camera().eye, camera.eye);
        assert_eq!(island.camera().half_height, camera.half_height);
    }

    #[test]
    fn fixed_steps_match_across_frame_rates() {
        let mut island = Island::new();
        for _ in 0..60 {
            island.advance(1. / HZ, -1., 0.);
        }
        let expected = island.boat_matrix();
        for fps in [24, 30, 50, 75, 120, 144] {
            island.reset();
            for _ in 0..fps {
                island.advance(1. / fps as f32, -1., 0.);
            }
            assert_eq!(island.boat_matrix(), expected, "{fps} fps");
        }
    }

    #[test]
    fn elapsed_time_is_bounded_and_reset_drops_fractional_ticks() {
        let mut island = Island::new();
        let start = island.boat_matrix();
        island.advance(0.75 / HZ, 1., 0.);
        island.reset();
        island.advance(0.5 / HZ, 1., 0.);
        assert_eq!(island.boat_matrix(), start);
        island.reset();
        island.advance(10., 1., 0.);
        let bounded = island.boat_matrix();
        island.reset();
        for _ in 0..6 {
            island.advance(1. / HZ, 1., 0.);
        }
        assert_eq!(island.boat_matrix(), bounded);
    }

    #[test]
    fn replay_step_by_step_matches_instant_replay() {
        let mut island = Island::new();
        island.replay();
        let expected = island.boat_matrix();
        island.reset();
        for tick in 0..156 {
            let before = island.boat_matrix();
            assert_eq!(island.replay_frame(tick), tick == 155);
            assert_ne!(island.boat_matrix(), before);
        }
        assert_eq!(island.boat_matrix(), expected);
        assert!(island.replay_frame(156));
        assert_eq!(island.boat_matrix(), expected);
    }

    #[test]
    fn replay_ends_in_open_water_independent_of_initial_state() {
        let mut island = Island::new();
        island.replay();
        let expected = island.boat_matrix();
        assert!(!island.docked());
        assert!((expected[12] - 1.322284).abs() < 1e-4);
        assert!((expected[14] - 6.470468).abs() < 1e-4);
        island.orbit(1.);
        island.zoom_by(0.8);
        island.advance(0.073, 1., -1.);
        island.replay();
        assert_eq!(island.boat_matrix(), expected);
    }
}
