//! Rust game shared by the native window, browser and offscreen replay.
//! WASD, Shift and Space. Collect the six pearls, pass through the arch. E resets.
use tide3d::{gltf::Model, prelude::*};

const START: Vec3 = Vec3::new(0., 0., 5.);
const BASE: f64 = 1_000_000_000.;
const SCHOOL: usize = 10_000;
const EXIT: f32 = -24.;
const GOLD: u32 = 0xffa41a;
const INK: u32 = 0x132c42;
const FOAM: u32 = 0xfff4cf;

pub struct Atoll {
    pilot: Character,
    world: World,
    physics: Physics,
    chests: Vec<(Entity, NodeId, Vec3)>,
    pearls: Vec<(NodeId, Vec3, bool)>,
    regions: Regions,
    scenery: NodeId,
    diver: NodeId,
    fins: [NodeId; 2],
    barrier: NodeId,
    gate: Option<Entity>,
    finished: bool,
    group: NodeId,
    shoal: World,
    systems: Schedule,
    foot: Vec3,
    heading: f32,
    stride: f32,
    pending: SoundEvents<&'static str>,
    pub sounds: SoundEvents<&'static str>,
}

fn piece(c: u32, [x, y, z]: [f32; 3], [w, h, d]: [f32; 3]) -> Object {
    Object::cube(c).at(x, y, z).scale(w, h, d)
}

fn diver(app: &mut App, parent: NodeId) -> (NodeId, [NodeId; 2]) {
    let root = app.add_to(parent, Object::group());
    // Brass helmet with a thick rubber seal, two glass ports and a diving lamp.
    for part in [
        Object::sphere(GOLD)
            .at(0., 1.43, 0.)
            .scale(1.35, 1.21, 1.24),
        Object::cylinder(INK).at(0., 1., 0.).scale(0.96, 0.18, 0.96),
        Object::sphere(INK)
            .at(0., 1.4, 0.34)
            .scale(1.24, 0.97, 0.79),
        Object::sphere(0x10506a)
            .at(0., 1.4, 0.4)
            .scale(1.12, 0.82, 0.72),
        Object::cylinder(FOAM)
            .at(0., 0.72, 0.)
            .scale(0.84, 0.62, 0.71),
        Object::cylinder(INK)
            .at(0., 0.48, 0.)
            .scale(0.87, 0.15, 0.73),
        piece(GOLD, [0., 0.75, 0.34], [0.41, 0.21, 0.08]),
        piece(INK, [0., 0.82, -0.4], [0.61, 0.75, 0.26]),
        Object::sphere(INK).at(0., 2., 0.06).scale(0.43, 0.32, 0.38),
    ] {
        app.add_to(root, part);
    }
    let glow = app.add_material(StandardMaterial::new().unlit());
    app.add_to(
        root,
        Object::sphere(0xbaffff)
            .at(0., 2., 0.22)
            .scale(0.27, 0.19, 0.13)
            .material(glow),
    );
    let fins = [-1., 1.].map(|s| {
        for part in [
            Object::sphere(0x83fffe)
                .at(0.19 * s, 1.42, 0.735)
                .scale(0.097, 0.22, 0.065)
                .material(glow),
            Object::cylinder(INK)
                .at(0.64 * s, 1.44, 0.)
                .rotate(0., 0., 1.571)
                .scale(0.43, 0.15, 0.43),
            Object::cylinder(FOAM)
                .at(0.72 * s, 1.44, 0.)
                .rotate(0., 0., 1.571)
                .scale(0.3, 0.055, 0.3),
            Object::sphere(GOLD)
                .at(0.49 * s, 0.76, 0.)
                .scale(0.34, 0.55, 0.32),
            Object::sphere(INK)
                .at(0.52 * s, 0.52, 0.09)
                .scale(0.31, 0.33, 0.31),
            Object::cylinder(0x4dd9d3)
                .at(0.16 * s, 0.85, -0.55)
                .scale(0.23, 0.64, 0.23),
            Object::sphere(0xddddca)
                .at(0.16 * s, 1.17, -0.55)
                .scale(0.23, 0.21, 0.23),
        ] {
            app.add_to(root, part);
        }
        let fin = app.add_to(root, Object::group().at(s * 0.21, 0., 0.));
        app.add_to(
            fin,
            Object::cylinder(INK)
                .at(0., 0.31, 0.)
                .scale(0.28, 0.36, 0.28),
        );
        app.add_to(fin, piece(0xfc601d, [0., 0.105, 0.08], [0.34, 0.19, 0.59]));
        fin
    });
    (root, fins)
}

fn height(x: f64, z: f64) -> f32 {
    let (x, z) = ((x - BASE) as f32, (z - BASE) as f32);
    let reefs = (x.abs() - 3.3).clamp(0., 12.);
    -0.055 + reefs * (0.39 + 0.22 * (x * 0.69 + z * 0.81).sin() + 0.17 * (z * 0.76 - x * 0.3).cos())
}

fn gardens(app: &mut App, root: NodeId) {
    for side in [-1., 1.] {
        for i in 0..40 {
            let t = i as f32 * 4.92 + side;
            let x = side * (4.15 + 1.28 * t.sin());
            let z = 10. - i as f32 * 1.1;
            let y = height(BASE + x as f64, BASE + z as f64);
            let plant = app.add_to(
                root,
                Object::group().at(x, y, z).rotate(0., 0.6 * t.cos(), 0.),
            );
            if i % 3 == 0 {
                for (j, ang) in [-0.62, -0.32, 0., 0.42, 0.68].into_iter().enumerate() {
                    let length = 1.3 + (t + j as f32).cos() * 0.63;
                    app.add_to(
                        plant,
                        Object::sphere([0x008c84, 0x25c997, 0x249491][j % 3])
                            .scale(0.21, length, 0.11)
                            .at(-ang * 0.65, length * 0.38, 0.)
                            .rotate(0., 0., ang),
                    );
                }
            } else {
                let color = [0xff5867, 0xfe8753, 0xb154ae, 0xf8487b][i % 4];
                let k = 0.88 + 0.33 * t.sin();
                app.object(plant).set_scale(k, k, k);
                for (x, y, h, angle) in [
                    (0., 0.45, 1., 0.),
                    (-0.24, 0.44, 0.65, 1.),
                    (0.24, 0.58, 0.65, -1.),
                    (-0.49, 0.77, 0.49, 0.18),
                    (0.46, 1., 0.55, -0.12),
                    (0., 1.17, 0.63, -0.05),
                ] {
                    app.add_to(
                        plant,
                        Object::cylinder(color)
                            .scale(0.18, h, 0.18)
                            .at(x, y, 0.)
                            .rotate(0., 0., angle),
                    );
                    if y > 0.7 {
                        app.add_to(
                            plant,
                            Object::sphere(0xffb99b)
                                .scale(0.2, 0.21, 0.2)
                                .at(x, y + h * 0.5, 0.),
                        );
                    }
                }
            }
        }
    }
    for i in 0..52 {
        let z = 8. - i as f32 * 0.75;
        for x in [-0.85, 0.85] {
            let c = [0xffe5a1, 0xe7c286, 0xf8d899, 0xffedae][(i + usize::from(x > 0.)) % 4];
            app.add_to(root, piece(c, [x, -0.04, z], [1.66, 0.082, 0.719]));
        }
    }
}

fn home(i: usize) -> Vec3 {
    let hash = |n: usize| ((i * 7919 + n * 7349) % 10009) as f32 * 0.0001;
    let x = (i % 100) as f32 * 2.6 - 130. + hash(1) * 1.6;
    let z = (i / 100) as f32 * 2.6 - 141. + hash(4) * 2.;
    // Keep the lane between the chase camera and the diver unobstructed.
    let y = if (-3.8..6.8).contains(&x) {
        5.5 + hash(11) * 3.
    } else {
        1.1 + hash(7) * 5.
    };
    Vec3::new(x, y, z)
}

struct Swimmer {
    index: usize,
    origin: Vec3,
    phase: f32,
}

pub fn build() -> Result<(App, Atoll), String> {
    let mut app = App::new();
    app.title = "Tide3D / Pearl Passage · WASD · Space · E".into();
    app.background = 0x247fa1;
    app.fog = Some(Fog::new(app.background, 8., 31.));
    app.camera = PerspectiveCamera::new(44., 0.12, 36.);
    app.shadows = true;
    app.shadow_radius = 20.;
    app.lod_pixels = 58.;
    app.add_light(AmbientLight::new(0xb5ecff, 0.73))?;
    app.add_light(SunLight::new(0xfff7df, 3.05).from(-0.48, 0.91, 0.45))?;
    let regions = Regions::new(8., 4, 2)?
        .with_terrain(0xf4d9a2, height)
        .with_instances(Geometry::Icosahedron, 22, |cell, i| {
            let x = ((i * 47 + cell.z.unsigned_abs() as usize) % 97) as f32 * 0.082;
            let z = ((i * 61 + cell.x.unsigned_abs() as usize) % 101) as f32 * 0.079;
            let wx = f64::from(cell.x) * 8. + x as f64;
            let wz = f64::from(cell.z) * 8. + z as f64;
            let k = if (wx - BASE).abs() < 2. {
                0.
            } else {
                0.27 + 0.17 * (i % 6) as f32
            };
            Instance::new([0x587984, 0x3d6470, 0x467688, 0x8bb4ac][i % 4])
                .at(x, height(wx, wz), z)
                .scale(1.35 * k, k, k)
        });
    let scenery = app.add(Object::group());
    gardens(&mut app, scenery);
    let (diver, fins) = diver(&mut app, scenery);
    let mut world = World::new([-2.65, -28.], [2.65, 7.]);
    let pilot = Character::new(world.spawn(START, Shape::Actor));
    let physics = Physics::new().gravity(12.);
    // Pairs of broad steps lead to the pearl pedestals.
    let mut pearls = vec![];
    let pearl = app.add_material(
        StandardMaterial::new()
            .emissive(0x9affff, 0.84)
            .roughness(0.22),
    );
    let brass = app.add_material(StandardMaterial::new().emissive(0xff9200, 0.35));
    for i in 0..6 {
        let z = 1.5 - i as f32 * 4.25;
        let h = if i % 2 == 0 { 0. } else { 0.24 };
        if h > 0. {
            app.add_to(scenery, piece(0x568f88, [0., h * 0.5, z], [3., h, 2.2]));
            app.add_to(
                scenery,
                piece(0xc9e7be, [0., h - 0.02, z], [3.03, 0.045, 2.23]),
            );
            physics.add(
                &mut world,
                Vec3::new(0., h * 0.5, z),
                RigidBody::fixed(Vec3::new(3., h, 2.2)),
            );
        }
        let p = Vec3::new(0., 1.04 + h, z);
        let ring = app.add_to(scenery, Object::group());
        app.add_to(
            ring,
            Object::torus(GOLD).scale(1.24, 1.24, 0.53).material(brass),
        );
        app.add_to(
            ring,
            Object::sphere(FOAM).scale(0.41, 0.41, 0.41).material(pearl),
        );
        pearls.push((ring, p, false));
    }
    let mut chests = Vec::new();
    for side in [-1., 1.] {
        for i in 0..4 {
            let pos = Vec3::new(side * 2.02, 3. + i as f32, -(i as f32) * 7.);
            let id = physics.add(&mut world, pos, RigidBody::cube(0.72).bounce(0.55));
            let node = app.add_to(scenery, Object::group());
            app.add_to(node, piece(0xab5030, [0.; 3], [0.7; 3]));
            for x in [-0.245, 0.245] {
                app.add_to(node, piece(GOLD, [x, 0., 0.], [0.08, 0.72, 0.72]));
            }
            app.add_to(node, piece(INK, [0., 0., 0.35], [0.15, 0.18, 0.03]));
            chests.push((id, node, pos));
        }
        for i in 0..6 {
            let z = 2. - i as f32 * 5.2;
            let h = if i == 5 {
                4.5
            } else {
                1.5 + (i % 3) as f32 * 0.74
            };
            let x = side * 3.28;
            for (y, w, d, c) in [
                (0.18, 1., 0.36, 0x32606b),
                (0.41, 0.88, 0.14, 0x83cfbb),
                (h * 0.5, 0.65, h, 0x56a198),
                (h - 0.23, 0.72, 0.11, GOLD),
                (h, 0.99, 0.28, 0x336376),
                (h + 0.15, 0.89, 0.095, 0x89f5d1),
            ] {
                app.add_to(scenery, Object::cylinder(c).at(x, y, z).scale(w, d, w));
            }
        }
    }
    app.add_to(scenery, piece(0x214958, [0., 4.4, EXIT], [7.4, 0.66, 0.8]));
    app.add_to(scenery, piece(GOLD, [0., 4.65, EXIT], [7.48, 0.09, 0.86]));
    let barrier = app.add_to(scenery, piece(0xff6951, [0., 1.2, EXIT], [6.2, 0.35, 0.35]));
    let gate = Some(lock(&mut world));
    let mut shoal = World::new([-180.; 2], [180.; 2]);
    let fish = Model::from_glb(include_bytes!("data/reef.glb"))?;
    let group = app.add_crowd(fish, 0, SCHOOL, |i| {
        let origin = home(i);
        let id = shoal.spawn(origin, Shape::Actor);
        shoal.insert(
            id,
            Swimmer {
                index: i,
                origin,
                phase: i as f32 * 0.7161,
            },
        );
        let k = 0.17 + (i % 5) as f32 * 0.033;
        (
            Instance::new([0xffce83, 0xfffddc, 0xff9074, 0xfde391][i % 4])
                .at(origin.x, origin.y, origin.z)
                .scale(k, k, k),
            Playback {
                offset: (i % 13) as f32 * 0.097,
                speed: 0.6 + (i % 9) as f32 * 0.08,
            },
        )
    })?;
    app.crowd(group)?.set_cull_radius(Some(4.))?;
    let mut systems = Schedule::new(Jobs::new(4));
    systems.add(|world, tick| {
        world.update_actors::<Swimmer>(tick.jobs, |_, _, fish| {
            let a = fish.phase + tick.tick as f32 * tick.delta * 0.83;
            fish.origin + Vec3::new(1.24 * a.sin(), 0.28 * (a * 2.).cos(), 0.61 * a.cos())
        });
    });
    let mut game = Atoll {
        pilot,
        world,
        physics,
        chests,
        pearls,
        regions,
        scenery,
        diver,
        fins,
        barrier,
        gate,
        finished: false,
        group,
        shoal,
        systems,
        foot: START,
        heading: 0.35,
        stride: 0.,
        pending: SoundEvents::default(),
        sounds: SoundEvents::default(),
    };
    game.update(&mut app, Time::default());
    Ok((app, game))
}
fn lock(world: &mut World) -> Entity {
    world.spawn(
        Vec3::new(0., 0., EXIT),
        Shape::Obstacle {
            x_radius: 3.4,
            z_radius: 0.32,
        },
    )
}
impl Atoll {
    pub fn position(&self) -> Vec3 {
        self.foot
    }
    pub fn progress(&self) -> (usize, bool) {
        (self.pearls.iter().filter(|p| p.2).count(), self.finished)
    }
    pub fn cell(&self) -> Cell {
        self.regions.view().center()
    }
    fn restart(&mut self) {
        self.world.teleport(self.pilot.actor(), START);
        self.pilot = Character::new(self.pilot.actor());
        for (id, _, pos) in &self.chests {
            self.world.teleport(*id, *pos);
            self.world.insert(*id, RigidBody::cube(0.72).bounce(0.55));
        }
        self.finished = false;
        self.foot = START;
        self.heading = 0.35;
        self.stride = 0.;
        if self.gate.is_none() {
            self.gate = Some(lock(&mut self.world))
        }
        for (_, _, taken) in &mut self.pearls {
            *taken = false;
        }
    }
}
impl Game for Atoll {
    fn fixed_update(&mut self, app: &mut App, step: Step) {
        self.systems.run(&mut self.shoal);
        if app.input.pressed(Action::Interact) {
            self.restart();
            return;
        }
        for hit in self.physics.step(&mut self.world) {
            if hit.speed > 2. && hit.position.distance(self.foot) < 5. {
                self.pending.emit("thud", hit.position, step.tick);
            }
        }
        let m = self
            .pilot
            .step_on(&mut self.world, &app.input, &self.physics)
            .unwrap();
        let d = m.position - self.foot;
        self.foot = m.position;
        if m.jumped {
            self.pending.emit("jump", self.foot, step.tick)
        }
        if m.landed {
            self.pending.emit("land", self.foot, step.tick)
        }
        if d.x.abs() + d.z.abs() > 0.0001 {
            self.stride += d.x.hypot(d.z) * 4.;
            let angle = d.x.atan2(d.z) - self.heading;
            self.heading += angle.sin().atan2(angle.cos()) * 0.24;
        }
        for (_, p, taken) in &mut self.pearls {
            if !*taken && (p.x - self.foot.x).hypot(p.z - self.foot.z) < 0.91 {
                *taken = true;
                self.pending.emit("pickup", *p, step.tick);
            }
        }
        if self.progress().0 == self.pearls.len()
            && let Some(gate) = self.gate.take()
        {
            self.world.despawn(gate);
            self.pending.emit("gate", self.foot, step.tick);
        }
        self.finished |= self.gate.is_none() && self.foot.z < EXIT;
    }
    fn update(&mut self, app: &mut App, _time: Time) {
        self.sounds.drain().for_each(drop);
        std::mem::swap(&mut self.sounds, &mut self.pending);
        let p = self.foot;
        let t = self.systems.tick() as f32 / 60.;
        self.regions
            .update(app, [BASE + p.x as f64, 0., BASE + p.z as f64])
            .unwrap();
        let view = self.regions.view();
        let o = view.local([BASE, 0., BASE]);
        for id in [self.scenery, self.group] {
            app.object(id).set_position(o.x, o.y, o.z);
        }
        app.camera.target = o + Vec3::new(p.x, 1.12, p.z - 1.95);
        app.camera.eye = o + Vec3::new(p.x + 3.25, 4.46, p.z + 7.6);
        app.object(self.diver)
            .set_position(p.x, p.y + 0.04, p.z)
            .set_rotation(0., self.heading, 0.);
        for (i, id) in self.fins.iter().enumerate() {
            let swing = self.stride.sin() * (if i == 0 { 1. } else { -1. });
            app.object(*id).set_position(
                (i as f32 - 0.5) * 0.42,
                swing.max(0.) * 0.14,
                0.19 * swing,
            );
        }
        for (i, (id, pos, taken)) in self.pearls.iter().enumerate() {
            app.object(*id)
                .set_position(pos.x, pos.y + (t * 2.5 + i as f32).sin() * 0.15, pos.z)
                .set_rotation(0., 0.32 + (t * 1.8 + i as f32).sin() * 0.55, 0.)
                .set_visible(!*taken);
        }
        for (entity, id, _) in &self.chests {
            let p = self.world.position(*entity).unwrap();
            app.object(*id).set_position(p.x, p.y, p.z);
        }
        app.object(self.barrier).set_visible(self.gate.is_some());
        app.animation_time = t;
        let mut fish = app.crowd(self.group).unwrap();
        for (e, swimmer) in self.shoal.query::<Swimmer>() {
            let p = self.shoal.position(e).unwrap();
            fish.set_position_at(swimmer.index, p.x, p.y, p.z).unwrap();
        }
    }
}

fn main() -> AppResult {
    let (app, game) = build()?;
    app.run_game(game)
}
