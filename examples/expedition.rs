//! Collect six sun cells to light the forest gate. E restarts the trail.
//! Move with WASD or arrows, hold Shift to sprint, press Space to hop.
use tide3d::prelude::*;

const START: Vec3 = Vec3::new(0., 0., 4.);
const SIDE: i32 = 8;
const BASE: f64 = 1_000_000_000.;
const N: usize = 6;

struct Drone {
    node: NodeId,
    home: Vec3,
    phase: f32,
}

struct Pickup {
    trigger: Entity,
    crystal: NodeId,
    lamp: NodeId,
    taken: bool,
}

pub struct Expedition {
    world: World,
    systems: Schedule,
    pilot: Character,
    foot: Vec3,
    origin: FloatingOrigin,
    tiles: Vec<(Option<Cell>, NodeId)>,
    scenery: NodeId,
    robot: NodeId,
    boots: [NodeId; 2],
    pickups: [Pickup; N],
    barrier: NodeId,
    gate: Option<Entity>,
    finished: bool,
    stride: f32,
    yaw: f32,
}

fn block(hex: u32, [x, y, z]: [f32; 3], [w, h, d]: [f32; 3]) -> Object {
    Object::cube(hex).at(x, y, z).scale(w, h, d)
}

// Generate an 8 x 8 patch in its own frame. Never round the world offset to f32.
fn ground(cell: Cell, i: usize) -> Instance {
    let start = (BASE / f64::from(SIDE)) as i32;
    let a = i as i32 % SIDE;
    let b = i as i32 / SIDE;
    let x = (cell.x - start) * SIDE + a;
    let z = (cell.z - start) * SIDE + b;
    let n = (x * 31 + z * 53 + x * z * 37).rem_euclid(7) as usize;
    let (top, hex) = if (-4..=-1).contains(&z) {
        (-0.29, [0x0b9dad, 0x17babc, 0x21b4c6, 0x14aaba][n % 4])
    } else if x.abs() < 2 {
        (0., [0xeab16e, 0xebb978, 0xf4c78c][n % 3])
    } else {
        let h = (x.abs() - 5).clamp(0, 5) as f32 * 0.36;
        (h, [0x8dbd59, 0x92c75b, 0x9acb60, 0x90c467][n % 4])
    };
    Instance::new(hex)
        .at(a as f32, (top - 1.) / 2., b as f32)
        .scale(1., 1. + top, 1.)
}

fn obstacle(world: &mut World, x: f32, z: f32, rx: f32, rz: f32) -> Entity {
    world.spawn(
        Vec3::new(x, 0., z),
        Shape::Obstacle {
            x_radius: rx,
            z_radius: rz,
        },
    )
}

fn landscape(app: &mut App, root: NodeId, world: &mut World) {
    // Timber footbridge over a turquoise stream.
    for i in 0..12 {
        let z = -4.5 + (i as f32 + 0.5) / 3.;
        app.add_to(
            root,
            block(
                [0xb36535, 0xc57942, 0xe09350][i % 3],
                [0., -0.06, z],
                [3.2, 0.16, 0.315],
            ),
        );
    }
    for i in 0..75 {
        let x = (i * 37 % 103) as f32 * 0.24 - 12.;
        let z = -4.45 + (i * 83 % 101) as f32 * 0.039;
        app.add_to(
            root,
            block(
                0x85eff1,
                [x, -0.28, z],
                [0.22 + (i % 5) as f32 * 0.1, 0.02, 0.055],
            ),
        );
    }
    for side in [-1., 1.] {
        obstacle(world, side * 9.2, -2.5, 8., 2.8);
        app.add_to(
            root,
            block(0x924721, [side * 1.48, 0.54, -2.5], [0.13, 0.17, 4.32]),
        );
        for z in [-4.5, -2.5, -0.5] {
            let x = side * 1.48;
            app.add_to(root, block(0x75422e, [x, 0.19, z], [0.25, 1.19, 0.25]));
            app.add_to(root, block(0xffcc75, [x, 0.79, z], [0.29, 0.10, 0.29]));
            obstacle(world, x, z, 0.47, 0.47);
        }
        // Offset tree lines leave the lane and camera sightline open.
        for i in 0..24 {
            let z = (i / 2) as f32 * 3.25 - 26. + side * 0.48;
            if (-5.3..0.5).contains(&z) {
                continue;
            }
            let x = side * (3.9 + (i % 2) as f32 * 3.1 + (i as f32 * 3.8 + side).sin() * 0.58);
            let y = (x.abs().round() - 5.).max(0.) * 0.36;
            let size = 0.85 + 0.08 * ((i * 7) % 5) as f32;
            let tree = app.add_to(root, Object::group().at(x, y, z).scale(size, size, size));
            app.add_to(tree, block(0x824023, [0., 0.59, 0.], [0.42, 1.18, 0.42]));
            let palette = if i % 5 == 0 {
                [0xa84e24, 0xe27326, 0xffaa32]
            } else {
                [0x11574a, 0x167659, 0x38a667]
            };
            for (tier, color) in palette.into_iter().enumerate() {
                let k = tier as f32;
                let width = 2.34 - k * 0.49;
                app.add_to(
                    tree,
                    Object::cone(color)
                        .at(0., 1.51 + k * 0.66, 0.)
                        .scale(width, 1.92, width),
                );
            }
            obstacle(world, x, z, 0.55, 0.55);
        }
        for i in 0..105 {
            let z = (i * 73 % 157) as f32 / 4. - 28.;
            if (-4.58..-0.42).contains(&z) {
                continue;
            }
            let x = side * (1.8 + (i * 17 % 29) as f32 * 0.105);
            let h = 0.12 + (i % 4) as f32 * 0.046;
            app.add_to(
                root,
                block(0x488e43, [x, h / 2., z], [0.06, h, 0.07]).rotate(0., 0., 0.26 * side),
            );
            if i % 3 == 0 {
                app.add_to(
                    root,
                    block(
                        [0xfef1c4, 0xf55344, 0xffbd32][i % 7 % 3],
                        [x, h, z],
                        [0.17, 0.13, 0.17],
                    ),
                );
            } else {
                app.add_to(
                    root,
                    block(0xf3d39d, [x * 0.3, 0.004, z], [0.12, 0.012, 0.08]),
                );
            }
        }
        for z in [4., -8.7, -13., -18.] {
            let x = side * 2.56;
            obstacle(world, x, z, 0.78, 0.72);
            for (dx, dz, r) in [(0., 0., 1.), (0.51, -0.35, 0.52), (-0.38, 0.32, 0.43)] {
                app.add_to(
                    root,
                    Object::new(Geometry::Icosahedron, 0x718691)
                        .at(x + dx, 0.12, z + dz)
                        .rotate(0.28, 0.61, 0.33)
                        .scale(r * 1.3, r, r * 1.14),
                );
            }
        }
        let pillar = side * 1.66;
        obstacle(world, pillar, -16.7, 0.66, 0.66);
        app.add_to(
            root,
            block(0x264858, [pillar, 1.5, -16.7], [0.56, 3., 0.62]),
        );
        app.add_to(
            root,
            block(0xffac42, [pillar, 2.72, -16.7], [0.66, 0.17, 0.72]),
        );
    }
    app.add_to(root, block(0x254557, [0., 3., -16.7], [4.4, 0.66, 0.68]));
}

fn robot(app: &mut App, scene: NodeId) -> (NodeId, [NodeId; 2]) {
    let body = app.add_to(scene, Object::group());
    let orange = 0xff6618;
    let navy = 0x142841;
    let cream = 0xffebc4;
    for part in [
        block(orange, [0., 0.79, 0.], [0.81, 0.78, 0.57]),
        block(navy, [0., 1.13, 0.], [0.58, 0.17, 0.48]),
        block(orange, [0., 1.57, 0.], [1.24, 0.81, 0.83]),
        block(cream, [0., 1.57, 0.415], [1.13, 0.68, 0.09]),
        block(navy, [0., 1.57, 0.465], [1.02, 0.56, 0.11]),
        block(cream, [0., 0.85, 0.29], [0.51, 0.25, 0.08]),
        block(navy, [0., 0.84, -0.33], [0.62, 0.68, 0.31]),
        block(0x48e2ce, [0., 0.89, -0.5], [0.39, 0.13, 0.08]),
        block(navy, [-0.32, 2.09, 0.], [0.062, 0.3, 0.062]),
        Object::sphere(0xffcc20)
            .at(-0.32, 2.27, 0.)
            .scale(0.22, 0.22, 0.22),
    ] {
        app.add_to(body, part);
    }
    let eyes = app.add_material(StandardMaterial::new().unlit());
    let feet = [-1., 1.].map(|s| {
        app.add_to(
            body,
            block(0x55ffff, [s * 0.235, 1.61, 0.53], [0.127, 0.237, 0.046]).material(eyes),
        );
        app.add_to(body, block(navy, [s * 0.67, 1.55, 0.], [0.16, 0.4, 0.39]));
        app.add_to(
            body,
            block(cream, [s * 0.57, 0.89, 0.], [0.24, 0.44, 0.35]).rotate(0., 0., s * 0.22),
        );
        app.add_to(body, block(navy, [s * 0.65, 0.56, 0.], [0.26, 0.28, 0.33]));
        let boot = app.add_to(body, Object::group().at(0.22 * s, 0., 0.));
        app.add_to(boot, block(navy, [0., 0.29, 0.], [0.23, 0.47, 0.22]));
        app.add_to(boot, block(0xcd4b20, [0., 0.13, 0.06], [0.36, 0.26, 0.54]));
        boot
    });
    (body, feet)
}

pub fn build() -> Result<(App, Expedition), String> {
    let mut app = App::new();
    app.title = "Tide3D / Sun Cell Trail • WASD · Shift · Space · E to restart".into();
    app.background = 0xafe8eb;
    app.shadows = true;
    app.shadow_radius = 24.;
    app.lod_pixels = 45.;
    app.camera = PerspectiveCamera::new(41., 0.1, 85.);
    app.add_light(AmbientLight::new(0xc7e5ff, 0.5))?;
    app.add_light(SunLight::new(0xffedca, 3.4).from(-0.45, 0.95, 0.6))?;
    let mut world = World::new([-5., -21.], [5., 8.]);
    let pilot = Character::new(world.spawn(START, Shape::Actor));
    let origin = FloatingOrigin::new(SIDE as f32, 3, 1)?;
    let tiles = origin
        .cells()
        .iter()
        .map(|_| {
            (
                None,
                app.add_instances(Geometry::Box, (SIDE * SIDE) as usize, |_| Instance::new(0)),
            )
        })
        .collect();
    let scenery = app.add(Object::group());
    landscape(&mut app, scenery, &mut world);
    let (robot, boots) = robot(&mut app, scenery);
    let glow = app.add_material(
        StandardMaterial::new()
            .emissive(0xffb300, 0.7)
            .roughness(0.28),
    );
    let pickups = std::array::from_fn(|i| {
        let z = 1. - 3. * i as f32;
        let trigger = world.spawn(Vec3::new(0., 0., z), Shape::Trigger { radius: 0.84 });
        let crystal = app.add_to(scenery, Object::group());
        app.add_to(
            crystal,
            Object::torus(0xffbd17)
                .scale(0.94, 0.94, 0.62)
                .material(glow),
        );
        app.add_to(
            crystal,
            Object::cube(0xffea55)
                .scale(0.31, 0.31, 0.31)
                .rotate(0., 0., std::f32::consts::FRAC_PI_4)
                .material(glow),
        );
        let lamp = app.add_to(
            scenery,
            block(
                0x132941,
                [0.5 * i as f32 - 1.25, 3., -16.33],
                [0.36, 0.36, 0.1],
            ),
        );
        Pickup {
            trigger,
            crystal,
            lamp,
            taken: false,
        }
    });
    let barrier = app.add_to(scenery, block(0xe34b1e, [0., 0.8, -16.7], [3., 0.31, 0.18]));
    let gate = Some(obstacle(&mut world, 0., -16.7, 1.8, 0.52));

    // The same entity handles are used for actors, components and collision.
    for i in 0..24 {
        let home = Vec3::new(if i % 2 == 0 { 2.1 } else { -2.1 }, 1.1, -(i as f32) + 5.);
        let e = world.spawn(home, Shape::Actor);
        let node = app.add_to(scenery, Object::group());
        for wing in [-1., 1.] {
            app.add_to(
                node,
                block(
                    if i % 3 == 0 { 0xff9934 } else { 0x5aeeff },
                    [0.095 * wing, 0., 0.],
                    [0.18, 0.048, 0.23],
                )
                .rotate(0., 0., 0.7 * wing),
            );
        }
        world.insert(
            e,
            Drone {
                node,
                home,
                phase: i as f32 * 2.48,
            },
        );
    }
    let mut systems = Schedule::default();
    systems.add(|world, tick| {
        world.update_actors::<Drone>(tick.jobs, |_, _, d| {
            let t = d.phase + tick.tick as f32 * tick.delta;
            d.home + Vec3::new(t.sin() * 0.67, (3. * t).sin() * 0.38, 0.65 * t.cos())
        });
    });
    let mut game = Expedition {
        world,
        systems,
        pilot,
        foot: START,
        origin,
        tiles,
        scenery,
        robot,
        boots,
        pickups,
        barrier,
        gate,
        finished: false,
        stride: 0.,
        yaw: 0.25,
    };
    game.update(&mut app, Time::default());
    Ok((app, game))
}

impl Expedition {
    pub fn position(&self) -> Vec3 {
        self.foot
    }
    pub fn cell(&self) -> Cell {
        self.origin.center()
    }
    pub fn finished(&self) -> bool {
        self.finished
    }
    pub fn collected(&self) -> usize {
        self.pickups.iter().filter(|p| p.taken).count()
    }

    fn rebase(&mut self, app: &mut App) {
        let changed = self
            .origin
            .update([BASE + self.foot.x as f64, 0., BASE + self.foot.z as f64])
            .unwrap();
        if !changed && self.tiles[0].0.is_some() {
            return;
        }
        let cells = self.origin.cells();
        for (cell, _) in &mut self.tiles {
            if cell.is_some_and(|c| !cells.contains(&c)) {
                *cell = None;
            }
        }
        for &cell in cells {
            let node = if let Some(&(_, id)) = self.tiles.iter().find(|(key, _)| *key == Some(cell))
            {
                id
            } else {
                let (key, id) = self
                    .tiles
                    .iter_mut()
                    .find(|(key, _)| key.is_none())
                    .unwrap();
                *key = Some(cell);
                let mut batch = app.instanced(*id);
                for i in 0..(SIDE * SIDE) as usize {
                    batch.set_at(i, ground(cell, i));
                }
                *id
            };
            let p = self.origin.cell_origin(cell);
            app.object(node).set_position(p.x, p.y, p.z);
        }
        let p = self.origin.local([BASE, 0., BASE]);
        app.object(self.scenery).set_position(p.x, p.y, p.z);
    }
}

impl Game for Expedition {
    fn fixed_update(&mut self, app: &mut App, step: Step) {
        self.systems.run(&mut self.world);
        if app.input.pressed(Action::Interact) {
            let actor = self.pilot.actor();
            self.world.teleport(actor, START);
            self.pilot = Character::new(actor);
            self.foot = START;
            self.finished = false;
            self.yaw = 0.25;
            self.stride = 0.;
            for p in &mut self.pickups {
                p.taken = false;
            }
            if self.gate.is_none() {
                self.gate = Some(obstacle(&mut self.world, 0., -16.7, 1.8, 0.52));
            }
        }
        let m = self.pilot.step(&mut self.world, &app.input).unwrap();
        let delta = m.position - self.foot;
        if self.gate.is_none()
            && self.foot.z >= -16.7
            && m.position.z < -16.7
            && m.position.x.abs() < 1.45
        {
            self.finished = true;
        }
        self.foot = m.position;
        if delta.x.abs() + delta.z.abs() > 0.0001 {
            self.stride += (delta.x * delta.x + delta.z * delta.z).sqrt() * 4.;
            let angle = delta.x.atan2(delta.z) - self.yaw;
            self.yaw += angle.sin().atan2(angle.cos()) * (step.delta * 13.);
        }
        for p in &mut self.pickups {
            if m.entered.contains(&p.trigger) {
                p.taken = true;
            }
        }
        if self.collected() == N
            && let Some(gate) = self.gate.take()
        {
            self.world.despawn(gate);
        }
    }

    fn update(&mut self, app: &mut App, _: Time) {
        self.rebase(app);
        let t = self.systems.tick() as f32 / 60.;
        let p = self.foot;
        app.object(self.robot)
            .set_position(p.x, p.y + 0.027 * (1. + (t * 3.).sin()), p.z)
            .set_rotation(0., self.yaw, 0.);
        for (i, boot) in self.boots.iter().enumerate() {
            let s = i as f32 * 2. - 1.;
            let walk = match self.pilot.animation().current() {
                Locomotion::Idle => 0.,
                Locomotion::Jump | Locomotion::Fall => s * 0.7,
                _ => s * self.stride.sin(),
            };
            app.object(*boot)
                .set_position(s * 0.22, walk.max(0.) * 0.16, walk * 0.21);
        }
        let local = self
            .origin
            .local([BASE + p.x as f64, 0., BASE + p.z as f64]);
        app.camera.eye = local + Vec3::new(4.5, 6.5, 8.);
        app.camera.target = local + Vec3::new(0., 0.61, -1.55);
        for (i, cell) in self.pickups.iter().enumerate() {
            app.object(cell.crystal)
                .set_visible(!cell.taken)
                .set_position(
                    0.,
                    0.99 + 0.16 * (t * 3. + i as f32).sin(),
                    1. - 3. * i as f32,
                )
                .set_rotation(0., 0.5 + 0.76 * (t * 1.8).sin(), 0.);
            app.object(cell.lamp)
                .set_color(if cell.taken { 0x36ffae } else { 0x132941 });
        }
        app.object(self.barrier).set_visible(self.gate.is_some());
        for (e, d) in self.world.query::<Drone>() {
            let p = self.world.position(e).unwrap();
            app.object(d.node).set_position(p.x, p.y, p.z).set_rotation(
                0.,
                t + d.phase,
                (t * 8. + d.phase).sin(),
            );
        }
    }
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn main() -> AppResult {
    let (app, game) = build()?;
    app.run_game(game)
}

#[test]
fn trail_opens_and_resets() {
    let (mut app, game) = build().unwrap();
    let mut run = GameLoop::new(game);
    let start = run.game.cell();
    app.input.set(Action::Forward, true);
    app.input.set(Action::Sprint, true);
    let step = Time {
        delta: 1. / 60.,
        ..Default::default()
    };
    for i in 1..=222 {
        app.input.set(Action::Jump, i == 88);
        run.advance(&mut app, step);
        if i == 105 {
            assert!(run.game.position().y > 0.6);
        }
    }
    assert_ne!(start, run.game.cell());
    assert_eq!(run.game.collected(), N);
    assert!(run.game.gate.is_none() && run.game.finished());
    app.input.release_all();
    app.input.set(Action::Interact, true);
    run.advance(&mut app, step);
    assert!(!run.game.finished());
    assert_eq!(run.game.position(), START);
    assert_eq!(run.game.collected(), 0);
    assert_eq!(run.game.cell(), start);
    app.input.release_all();
    app.input.set(Action::Left, true);
    for _ in 0..60 {
        run.advance(&mut app, step);
    }
    assert!(run.game.position().x > -2. && run.game.position().x < -1.6);
}
