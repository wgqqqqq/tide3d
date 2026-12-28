//! A small adventure shared by the desktop window, WebGPU, mobile and replay.
//! Gather six crystals, then cross the star gate. Space waves, E restarts.
use std::f32::consts::{PI, TAU};
use tide3d::{Vertex, gltf::Model, prelude::*};

const START: f32 = 5.;
const GATE: f32 = -17.;
const SCOUT: &[u8] = include_bytes!("../crates/tide3d-gltf/tests/data/scout.glb");
const GOLD: u32 = 0xffb139;
const ICE: u32 = 0x57faff;
const NIGHT: u32 = 0x102450;

pub struct Aurora {
    scout: NodeId,
    portal: NodeId,
    shadow: NodeId,
    crystals: Vec<(NodeId, Vec3, bool)>,
    position: Vec3,
    heading: f32,
    t: f32,
    wave_until: f32,
    finished: bool,
}

fn glow(app: &mut App, hex: u32, energy: f32) -> MaterialId {
    app.add_material(StandardMaterial::new().emissive(hex, energy))
}

// An unlit, procedurally painted sky. Its texture is independent of the
// environment probe, so it can be art-directed without changing reflections.
fn sky() -> Texture {
    let (width, height) = (1536, 512);
    let mut rgba = Vec::with_capacity((width * height * 4) as usize);
    let mut seed = 1701u32;
    for y in 0..height {
        let v = 1. - y as f32 / height as f32;
        for x in 0..width {
            let u = (x as f32 / width as f32 - 0.5) * (202. / 126.) + 0.5;
            let wave = 0.32 + 0.048 * (u * 43.).sin() + 0.09 * (u * 19. + 0.4).cos();
            let fold = v - wave;
            let ray = 0.65
                + 0.15 * (u * 722. + v * 14.).sin()
                + 0.12 * (u * 391.).cos()
                + 0.06 * (u * 2013.).sin();
            let glow = (-fold.max(0.) * 7. - fold.min(0.).abs() * 44.).exp() * ray;
            let haze = (-(v - 0.17).abs() * 7.).exp();
            let tint = Vec3::new(38., 237., 175.)
                .lerp(Vec3::new(118., 57., 237.), 0.5 + 0.5 * (u * 27.).sin());
            let mut c = Vec3::new(9., 14., 49.) + Vec3::new(103., 108., 136.) * haze + tint * glow;
            seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
            if seed % 510 < 2 {
                c += Vec3::splat(75. + (seed >> 25) as f32);
            }
            rgba.extend(c.to_array().map(|x| x as u8));
            rgba.push(255);
        }
    }
    Texture {
        width,
        height,
        rgba,
    }
}

// A single indexed primitive with a twisted, fluted brass cross-section.
// Its coarse level appears immediately. The fine page uploads over several frames.
fn ring() -> tide3d::Mesh {
    let (n, m) = (192, 24);
    let mut mesh = tide3d::Mesh {
        vertices: vec![],
        indices: vec![],
        transform: Mat4::IDENTITY,
        material: tide3d::Material {
            metallic: 0.72,
            roughness: 0.24,
            base_color: [0.95, 0.43, 0.09, 1.],
            texture: None,
        },
    };
    for i in 0..n {
        let a = TAU * i as f32 / n as f32;
        let radial = Vec3::new(a.cos(), a.sin(), 0.);
        for j in 0..m {
            let b = TAU * j as f32 / m as f32;
            let normal = radial * b.cos() + Vec3::Z * b.sin();
            let pos = radial * 2.86 + normal * (0.24 + 0.028 * (b * 4. + a * 24.).cos());
            mesh.vertices.push(Vertex {
                position: pos.to_array(),
                normal: normal.to_array(),
                uv: [0., 0.],
            });
            let k = i * m + j;
            let next = (i + 1) % n * m;
            let h = (j + 1) % m;
            mesh.indices
                .extend([k, next + j, i * m + h, i * m + h, next + j, next + h]);
        }
    }
    mesh
}

fn landscape(app: &mut App, light: MaterialId, torch: MaterialId) {
    let unlit = app.add_material(StandardMaterial::new().unlit());
    app.set_texture(Geometry::Plane, sky());
    app.add(
        Object::plane(0xffffff)
            .at(0., 11., -60.)
            .scale(202., 42., 1.)
            .material(unlit),
    );
    let moon = glow(app, 0xffdcae, 1.4);
    app.add(
        Object::sphere(0xffdb9f)
            .at(-10., 7., -45.)
            .scale(6., 6., 6.)
            .material(moon),
    );
    app.add(
        Object::cube(0x344a77)
            .at(0., -2., -15.)
            .scale(120., 0.5, 90.),
    );
    let mut seed = 14u32;
    let mut rand = || {
        seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
        (seed >> 8) as f32 / 16777216.
    };
    for side in [-1., 1.] {
        for i in 0..39 {
            let x = side * (4. + rand() * 18.);
            let z = 9. - i as f32 * 1.34;
            let r = 5. + rand() * 7.;
            let h = 3. + rand() * 9.;
            let p = x + side * 5.;
            app.add(Object::cone(0x394679).at(p, -2., z).scale(r, h * 2., r));
            app.add(Object::cone(0xb7d6ef).at(p, h * 0.78 - 2., z).scale(
                r * 0.24,
                h * 0.46,
                r * 0.24,
            ));
        }
        for i in 0..30 {
            let x = side * (4.2 + rand() * 4.8);
            let z = 9. - i as f32 * 1.54;
            let h = 2. + rand() * 4.;
            app.add(
                Object::new(Geometry::Icosahedron, 0x93bfe2)
                    .at(x, -1.6, z)
                    .scale(5.5, 3.3, 5.8),
            );
            for j in 0..3 {
                let w = h * (0.57 - 0.105 * j as f32);
                let y = h * (0.24 + j as f32 * 0.215);
                app.add(Object::cone(0x075164).at(x, y, z).scale(w, h * 0.56, w));
                app.add(Object::cone(0xc2eeff).at(x, y + h * 0.065, z).scale(
                    w * 0.84,
                    h * 0.465,
                    w * 0.84,
                ));
            }
        }
        for i in 0..15 {
            let z = 8. - i as f32 * 2.;
            let x = 3.16 * side;
            app.add(Object::cube(NIGHT).at(x, 0., z).scale(0.35, 0.49, 1.94));
            app.add(
                Object::cube(ICE)
                    .at(x, 0.26, z)
                    .scale(0.08, 0.04, 1.34)
                    .material(light),
            );
            if i % 2 == 0 {
                for (y, w, h, color) in [
                    (0.42, 0.43, 0.84, NIGHT),
                    (0.82, 0.57, 0.14, 0xad6743),
                    (1.1, 0.4, 0.48, GOLD),
                    (1.39, 0.62, 0.13, NIGHT),
                ] {
                    let o = Object::cylinder(color).at(x, y, z).scale(w, h, w);
                    app.add(if color == GOLD { o.material(torch) } else { o });
                }
                app.add(Object::cone(0xb9d8fd).at(x, 1.6, z).scale(0.55, 0.35, 0.55));
            }
        }
    }
    let tile = app.add_material(StandardMaterial::new().metallic(0.26).roughness(0.28));
    for i in 0..30 {
        let z = 9. - i as f32;
        for (x, w) in [(0., 3.46), (-2.37, 1.22), (2.37, 1.22)] {
            let c = if x == 0. {
                [0x486597, 0x425d90][i % 2]
            } else {
                0x233e66
            };
            app.add(
                Object::cube(c)
                    .at(x, -0.42, z)
                    .scale(w, 0.84, 0.977)
                    .material(tile),
            );
        }
        for x in [-1.68, 1.68] {
            app.add(
                Object::cube(0xeead67)
                    .at(x, 0., z)
                    .scale(0.054, 0.025, 0.94),
            );
        }
    }
    // Floating motes are ordinary instances and share one cube draw.
    for _ in 0..420 {
        let r = 0.014 + rand() * 0.051;
        app.add(
            Object::cube(0xb4ffff)
                .at(rand() * 36. - 18., rand() * 11., 9. - rand() * 42.)
                .scale(r, r, r)
                .material(light),
        );
    }
}

pub fn build() -> Result<(App, Aurora), String> {
    let mut app = App::new();
    app.background = 0x151946;
    app.camera = PerspectiveCamera::new(48., 0.08, 95.);
    app.post = PostProcess::aces().bloom(0.48).exposure(0.94);
    app.environment = Some(Environment::from_fn(|d| {
        let sky = d.y.max(0.);
        let rim = (d.x * 0.7 - d.z * 0.7).max(0.).powi(6);
        [
            0.075 + 0.21 * sky,
            0.12 + 0.47 * sky + rim,
            0.27 + 0.72 * sky + rim,
        ]
    }));
    app.lighting = Lighting::dark();
    app.add_light(SunLight::new(0xa7cbff, 2.).from(-3., 4., -2.))?;
    app.add_light(AmbientLight::new(0x93c7ff, 0.33))?;
    for z in [4., -3., -10., -17.] {
        app.add_light(PointLight::new(GOLD, 8.).at(-2., 1.7, z).range(5.))?;
        app.add_light(PointLight::new(ICE, 11.).at(2., 2., z).range(5.))?;
    }
    app.shadows = true;
    app.shadow_cascades = 3;
    app.shadow_radius = 21.;
    let light = glow(&mut app, ICE, 2.);
    let torch = glow(&mut app, 0xff7e15, 2.9);
    landscape(&mut app, light, torch);
    app.geometry_budget(GeometryBudget {
        resident_bytes: 1 << 20,
        upload_bytes: 64 << 10,
        refine_pixels: 70.,
    })?;
    let arch = app.add_mesh("star gate", ring())?;
    app.virtualize(arch)?;
    app.object(arch).set_position(0., 2., GATE);
    let portal = app.add(Object::group().at(0., 2., GATE));
    for i in 0..48 {
        let a = i as f32 * TAU / 48.;
        let r = 2.49;
        app.add_to(
            portal,
            Object::cube(ICE)
                .at(r * a.cos(), r * a.sin(), 0.)
                .scale(0.11, 0.3, 0.11)
                .rotate(0., 0., a)
                .material(light),
        );
        if i % 4 == 0 {
            app.add_to(
                portal,
                Object::cube(GOLD)
                    .at(3.32 * a.cos(), 3.32 * a.sin(), 0.)
                    .scale(0.36, 0.36, 0.36)
                    .rotate(0., 0., a + PI / 4.)
                    .material(torch),
            );
        }
    }
    let crystals = (0..6)
        .map(|i| {
            let pos = Vec3::new(
                if i % 2 == 0 { 0.52 } else { -0.52 },
                1.,
                2. - i as f32 * 3.12,
            );
            let id = app.add(Object::group().at(pos.x, pos.y, pos.z));
            for s in [1., -1.] {
                app.add_to(
                    id,
                    Object::cone(GOLD)
                        .at(0., 0.225 * s, 0.)
                        .scale(0.58, 0.45, 0.58)
                        .rotate(if s < 0. { PI } else { 0. }, 0., 0.)
                        .material(torch),
                );
            }
            app.add_to(
                id,
                Object::cube(0xffffc0)
                    .scale(0.7, 0.07, 0.07)
                    .material(light),
            );
            (id, pos, false)
        })
        .collect();
    let scout = app.add_character(Model::from_glb(SCOUT)?)?;
    app.play(scout, "Idle", 0.)?;
    let ink = app.add_material(StandardMaterial::new().unlit());
    let shadow = app.add(
        Object::cylinder(0x162443)
            .scale(1.08, 0.011, 0.75)
            .material(ink),
    );
    let mut game = Aurora {
        scout,
        portal,
        shadow,
        crystals,
        position: Vec3::new(0., 0., START),
        t: 0.,
        heading: 0.,
        wave_until: 0.,
        finished: false,
    };
    game.present(&mut app, 1.6);
    Ok((app, game))
}

impl Aurora {
    pub fn progress(&self) -> (usize, bool) {
        (self.crystals.iter().filter(|p| p.2).count(), self.finished)
    }
    fn present(&mut self, app: &mut App, aspect: f32) {
        let p = self.position;
        app.object(self.scout)
            .set_position(p.x, 0.02, p.z)
            .set_rotation(0., self.heading, 0.);
        app.object(self.shadow).set_position(p.x, 0.01, p.z);
        app.object(self.portal).set_rotation(0., 0., self.t * 0.18);
        for (id, pos, collected) in &self.crystals {
            app.object(*id)
                .set_visible(!collected)
                .set_position(pos.x, pos.y + 0.09 * (self.t * 2.8 + pos.z).sin(), pos.z)
                .set_rotation(0., self.t * 2., 0.);
        }
        // Give the lower corners to the touch controls in portrait.
        let narrow = ((1.1 - aspect) / 0.65).clamp(0., 1.);
        app.camera.eye = Vec3::new(p.x * 0.65 + 1.75, 2.28, p.z + 4.5)
            .lerp(Vec3::new(p.x + 1., 2.8, p.z + 6.25), narrow);
        app.camera.target = Vec3::new(p.x * 0.5, 1.22, p.z - 2.4)
            .lerp(Vec3::new(p.x * 0.86, 0.9, p.z - 2.4), narrow);
    }
}

impl Game for Aurora {
    fn fixed_update(&mut self, app: &mut App, step: Step) {
        self.t = app.animation_time;
        if app.input.pressed(Action::Interact) {
            self.finished = false;
            self.position = Vec3::new(0., 0., START);
            self.heading = 0.;
            self.wave_until = 0.;
            for p in &mut self.crystals {
                p.2 = false;
            }
            app.play(self.scout, "Idle", 0.).unwrap();
            return;
        }
        if self.finished {
            return;
        }
        let dir = app.input.direction();
        let moving = dir != Vec3::ZERO;
        if self.t < self.wave_until {
            return;
        }
        if moving {
            let speed = if app.input.held(Action::Sprint) {
                7.
            } else {
                4.
            };
            self.position += dir * step.delta * speed;
            self.position.x = self.position.x.clamp(-2.52, 2.52);
            self.position.z = self.position.z.clamp(GATE - 0.65, START + 1.);
            self.heading = dir.x.atan2(dir.z);
            for (_, pos, done) in &mut self.crystals {
                if (self.position - pos.with_y(0.)).length() < 1.03 {
                    *done = true
                }
            }
            self.finished =
                self.progress().0 == 6 && self.position.z < GATE && self.position.x.abs() < 1.9;
        }
        if app.input.pressed(Action::Jump) || self.finished {
            self.heading = 0.;
            self.wave_until = self.t + 1.6;
            app.play_once(self.scout, "Wave", 0.18).unwrap();
        } else {
            self.wave_until = 0.;
            app.play(self.scout, if moving { "Walk" } else { "Idle" }, 0.15)
                .unwrap();
        }
    }
    fn update(&mut self, app: &mut App, time: Time) {
        self.present(app, time.aspect);
    }
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn main() -> AppResult {
    let (app, game) = build()?;
    app.run_game(game)
}
