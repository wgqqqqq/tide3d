//! Lighthouse Island simulation shared by the desktop and WebGPU hosts.
//! Hosts pass screen-space input and elapsed seconds. No window or clock lives here.
use crate::common;
use tide3d::{Camera, Instance, Mat4, NodeId, Quat, Scene, Vec3};
use tide3d_world::{Entity, FixedClock, HZ, ObjectId, Shape, World};

const SPEED: f32 = 3.2;
const BUOYS: [Vec3; 3] = [
    Vec3::new(6.94, 0., -1.59),
    Vec3::new(1.93, 0., 4.84),
    Vec3::new(-7.05, 0., 1.57),
];
const PICKUP: Shape = Shape::Trigger { radius: 0.93 };

fn activate(world: &mut World, node: NodeId, position: Vec3) {
    if world.entity_for_object(node).is_none() {
        let zone = world.spawn(position, PICKUP);
        assert!(world.bind_object(zone, node));
    }
}

fn beacon(scene: &mut Scene, position: Vec3) -> NodeId {
    let transform = Mat4::from_rotation_translation(Quat::from_rotation_y(0.22), position);
    let node = scene.group(None, "Buoy", transform);
    let mut block = |name, center: [f32; 3], size: [f32; 3], color| {
        let local =
            Mat4::from_scale_rotation_translation(size.into(), Quat::IDENTITY, center.into());
        scene.cube(Some(node), name, local, color);
    };
    let navy = [28, 53, 76];
    let red = [246, 56, 44];
    let gold = [255, 182, 31];
    let foam = [180, 244, 235];
    block("Wake", [0., 0.045, 0.52], [0.63, 0.038, 0.07], foam);
    block("Wake", [-0.51, 0.045, -0.09], [0.07, 0.038, 0.5], foam);
    block("Keel", [0., 0.1, 0.], [0.74, 0.2, 0.74], navy);
    block("Float", [0., 0.29, 0.], [0.68, 0.18, 0.68], red);
    block(
        "Stripe",
        [0., 0.47, 0.],
        [0.56, 0.18, 0.56],
        [255, 250, 229],
    );
    block("Neck", [0., 0.64, 0.], [0.45, 0.16, 0.45], red);
    block("Deck", [0., 0.76, 0.], [0.53, 0.08, 0.53], navy);
    block("Lamp", [0., 0.93, 0.], [0.28, 0.26, 0.28], gold);
    block("Hood", [0., 1.10, 0.], [0.38, 0.08, 0.38], red);
    block("Mast", [0., 1.265, 0.], [0.05, 0.25, 0.05], navy);
    block("Flag", [0.19, 1.31, 0.], [0.34, 0.16, 0.05], gold);
    node
}

pub struct Island {
    scene: Scene,
    boat: NodeId,
    start: Mat4,
    yaw: f32,
    zoom: f32,
    docked: bool,
    world: World,
    actor: Entity,
    dock: Entity,
    buoys: Option<[NodeId; 3]>,
    clock: FixedClock,
}

impl Island {
    pub fn new() -> Self {
        Self::build(false)
    }

    pub fn mission() -> Self {
        Self::build(true)
    }

    fn build(mission: bool) -> Self {
        let mut scene = common::island();
        let boat = scene.find("Sailboat").expect("Sailboat group");
        let start = scene.local(boat);
        let mut world = World::new([-7.5, -6.5], [7.5, 7.25]);
        let actor = world.spawn(start.w_axis.truncate(), Shape::Actor);
        let dock = world.spawn(Vec3::new(-1.8, 0., 6.1), Shape::Trigger { radius: 2.05 });
        world.spawn(
            Vec3::new(-0.75, 0., -0.85),
            Shape::Obstacle {
                x_radius: 5.9,
                z_radius: 4.65,
            },
        );
        let buoys = mission.then(|| {
            // Keep the original sailing demo's decorative rocks passable.
            for (x, z) in [
                (5., -4.5),
                (-6., 3.5),
                (6.2, -3.88),
                (-5.46, 4.1),
                (2., 6.6),
                (-6.9, -4.4),
            ] {
                world.spawn(
                    Vec3::new(x, 0., z),
                    Shape::Obstacle {
                        x_radius: 0.8,
                        z_radius: 0.8,
                    },
                );
            }
            BUOYS.map(|position| {
                let node = beacon(&mut scene, position);
                activate(&mut world, node, position);
                node
            })
        });
        Self {
            scene,
            boat,
            start,
            yaw: 0.,
            zoom: 1.,
            docked: false,
            world,
            actor,
            dock,
            buoys,
            clock: FixedClock::default(),
        }
    }

    pub fn reset(&mut self) {
        self.scene.set_local(self.boat, self.start);
        self.world
            .teleport(self.actor, self.start.w_axis.truncate());
        if let Some(buoys) = self.buoys {
            for (node, position) in buoys.into_iter().zip(BUOYS) {
                self.scene.set_visible(node, true);
                activate(&mut self.world, node, position);
            }
        }
        self.yaw = 0.;
        self.zoom = 1.;
        self.docked = false;
        self.clock.reset();
    }

    pub fn collected(&self) -> u32 {
        self.buoys.as_ref().map_or(0, |buoys| {
            buoys
                .iter()
                .filter(|&&node| self.world.entity_for_object(node).is_none())
                .count() as u32
        })
    }

    /// Stable indices for HUD labels. A collected beacon has no anchor.
    pub fn buoys(&self) -> [Option<Vec3>; 3] {
        self.buoys.map_or([None; 3], |buoys| {
            buoys.map(|node| {
                Some(self.world.position(self.world.entity_for_object(node)?)? + Vec3::Y * 1.39)
            })
        })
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
            self.clock.reset();
            return;
        }
        let steps = self.clock.ticks(seconds);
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

    fn tick(&mut self, velocity: Vec3) {
        let motion = self
            .world
            .move_by(self.actor, velocity * (SPEED / HZ))
            .expect("boat actor");
        if motion.blocked_by.is_some() {
            return;
        }
        let mut next = motion.position;
        let at_dock = motion.entered.contains(&self.dock);
        // Copy the event handles before despawning. A removed trigger's
        // binding disappears even though its hidden node can be used again.
        if let Some(buoys) = self.buoys {
            let entered = motion.entered.to_vec();
            for zone in entered {
                if let Some(ObjectId::Native(node)) = self.world.object_id(zone)
                    && buoys.contains(&node)
                {
                    self.world.despawn(zone);
                    self.scene.set_visible(node, false);
                }
            }
        }
        let mut heading = (-velocity.z).atan2(velocity.x);
        if at_dock && (self.buoys.is_none() || self.collected() == 3) {
            self.docked = true;
            next = Vec3::new(-0.42, 0.03, 5.92);
            self.world.teleport(self.actor, next);
            heading = std::f32::consts::FRAC_PI_2;
        }
        self.scene.set_local(
            self.boat,
            Mat4::from_rotation_translation(Quat::from_rotation_y(heading), next),
        );
    }

    // Exclusive end ticks and world-space steering vectors. The return trip
    // passes through the entrance to the harbor a second time after pickup 3.
    const ROUTE: [(u32, f32, f32); 8] = [
        (80, 0.89, -4.19),
        (203, -1.74, 6.31),
        (264, -3.26, 0.09),
        (337, -0.785, 0.57),
        (450, -5.84, -1.53),
        (526, -0.01, -4.03),
        (602, 0., 4.05),
        (663, 5.25, 0.5),
    ];

    pub fn mission_ticks(&self) -> u32 {
        Self::ROUTE[Self::ROUTE.len() - 1].0
    }

    /// Feed the regular controller one tick of steering. Start at zero after reset.
    pub fn mission_frame(&mut self, tick: u32) -> bool {
        let Some(&(_, x, z)) = Self::ROUTE.iter().find(|&&(end, _, _)| tick < end) else {
            return true;
        };
        let camera = self.camera();
        let forward = camera.eye - camera.target;
        let screen = Quat::from_rotation_y(-forward.x.atan2(forward.z)) * Vec3::new(x, 0., z);
        self.advance(1. / HZ, screen.x, screen.z);
        tick + 1 == self.mission_ticks()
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
    fn mission_requires_all_pickups_before_docking() {
        let mut island = Island::mission();
        let base = Island::new().instances().len();
        assert_eq!(base, 898);
        let mut crossed_locked_dock = false;
        let mut pickups = vec![];
        for tick in 0..island.mission_ticks() {
            let count = island.collected();
            let finished = island.mission_frame(tick);
            assert_eq!(finished, tick + 1 == island.mission_ticks());
            assert_eq!(island.docked(), finished);
            if count != island.collected() {
                pickups.push(tick + 1);
                assert_eq!(island.collected(), count + 1);
                assert_eq!(island.buoys()[count as usize], None);
                assert_eq!(island.instances().len(), base + 11 * (3 - pickups.len()));
            }
            let boat = island.boat_matrix();
            if island.collected() < 3 && (boat[12] + 1.8).hypot(boat[14] - 6.1) < 2.05 {
                crossed_locked_dock = true;
            }
        }
        assert!(crossed_locked_dock);
        assert_eq!(pickups, [63, 247, 509]);
        assert_eq!(island.buoys(), [None; 3]);
        assert_eq!(&island.boat_matrix()[12..15], &[-0.42, 0.03, 5.92]);
        assert!(island.mission_frame(island.mission_ticks()));
    }

    #[test]
    fn mission_reset_reuses_geometry_and_retires_pickup_ids() {
        let mut island = Island::mission();
        let anchors = island.buoys();
        let original = island.instances().to_vec();
        assert_eq!(anchors, BUOYS.map(|p| Some(p + Vec3::Y * 1.39)));
        assert_eq!(original.len(), 931);
        for ticks in [80, 280, island.mission_ticks(), island.mission_ticks()] {
            let ids = island
                .buoys
                .unwrap()
                .map(|node| island.world.entity_for_object(node).unwrap());
            for tick in 0..ticks {
                island.mission_frame(tick);
            }
            let count = island.collected() as usize;
            assert!(count > 0);
            island.reset();
            island.reset();
            assert_eq!(island.collected(), 0);
            assert!(!island.docked());
            assert_eq!(island.buoys(), anchors);
            assert_eq!(island.instances(), original);
            for old in &ids[..count] {
                assert!(island.world.position(*old).is_none());
                assert_eq!(island.world.object_id(*old), None);
                assert!(!island.world.despawn(*old));
            }
        }
    }

    #[test]
    fn offshore_rocks_are_solid_during_a_mission() {
        let mut island = Island::mission();
        island.orbit(-16_f32.atan2(28.));
        for _ in 0..130 {
            island.advance(1. / HZ, 0., -1.);
        }
        let stopped = island.boat_matrix();
        assert!((stopped[14] + 3.08).abs() < 0.06);
        island.advance(0.1, 0., -1.);
        assert_eq!(island.boat_matrix(), stopped);
        island.advance(0.1, 0., 1.);
        assert!(island.boat_matrix()[14] > stopped[14]);
    }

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
