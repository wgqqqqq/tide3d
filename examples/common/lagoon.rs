//! The desktop and WebGPU hosts use exactly the same Rust scene.
use tide3d::prelude::*;

pub struct Lagoon {
    school: [NodeId; 3],
    finish: MaterialId,
}

fn color(rgb: u32, t: f32) -> u32 {
    let channel = |shift: u32| ((((rgb >> shift) & 255) as f32 * t).min(255.) as u32) << shift;
    channel(16) | channel(8) | channel(0)
}

pub async fn create(path: &str) -> Result<(App, Lagoon), String> {
    let mut app = App::new();
    app.title = "Tide3D  /  Lagoon".into();
    app.background = 0x021323;
    app.lod_pixels = 18.;
    // Exercise the opt-in parallel scan on the million-particle field.
    app.hierarchical_scan = true;
    app.add_light(AmbientLight::new(0xb4ebff, 0.62))?;
    app.add_light(SunLight::new(0xffecd2, 3.9).from(-0.5, 1., 0.9))?;
    app.add_light(PointLight::new(0x39e7ff, 11.).at(1.3, 1.4, -1.2).range(6.))?;
    app.add_light(PointLight::new(0xffbb91, 7.).at(-2., 0.1, 2.5).range(6.))?;

    // The second and third roots share geometry, materials and textures.
    let school = [
        app.load(path).await?,
        app.load(path).await?,
        app.load(path).await?,
    ];
    let finish = app
        .model_material(school[0], 0)
        .ok_or("Missing fish material")?;
    for (fish, scale) in school.iter().zip([1.0, 0.37, 0.31]) {
        app.object(*fish).set_scale(scale, scale, scale);
    }
    let specks = app.add_material(StandardMaterial::new().unlit());
    let mut seed = 117u32;
    let mut rand = || {
        seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
        (seed >> 8) as f32 / 16777216.
    };
    // Two rippling surfaces cut through a much larger volume of plankton.
    // Each dot is a real indexed quad. The camera sees only part of the field.
    app.add_instances(Geometry::Plane, 1_000_000, |i| {
        let j = i % 1000;
        let row = i / 1000;
        let x = (j as f32 + 0.24 * rand() - 500.) * 0.060;
        let d = (row % 500) as f32 / 500.;
        let z = 6.8 - 37. * d;
        let phase = 0.84 * x + 0.82 * z + 0.65 * (x * 1.13 - 0.35 * z).sin();
        let ripple = 0.54 * phase.sin()
            + 0.33 * (x * 1.07 - 0.79 * z).sin()
            + 0.12 * (x * 1.9 + z * 1.1).cos();
        let upper = row >= 500;
        let depth = (0.93 - d * 0.85).max(0.09);
        let light = 0.37 + 0.69 * rand().powi(2) + 0.35 * ripple;
        let size = 0.005 + 0.023 * rand().powi(3);
        let mut y = if upper {
            3.15 + 0.52 * ripple
        } else {
            -2.47 + 0.22 * x.sin() + ripple * 0.69
        };
        let mut tint = if upper {
            0x258bbb
        } else if row % 39 < 3 {
            0xbdffee
        } else {
            0x31d7e9
        };
        if rand() < 0.036 && (z < -1. || x.abs() > 3.7) {
            y += 4. * (rand() - 0.5);
            tint = if rand() < 0.16 { 0xffbd65 } else { 0x73d5ff };
        }
        Instance::new(color(tint, depth * light))
            .material(specks)
            .at(x, y, z)
            .scale(size, size, 1.)
    });
    let pearl = app.add_material(StandardMaterial::new().metallic(0.72).roughness(0.21));
    app.add_instances(Geometry::Sphere, 100, |_| {
        let x = (rand() - 0.5) * 16.;
        let y = (rand() - 0.5) * 7.2;
        let z = -0.8 - rand() * 7.;
        let s = 0.025 + 0.15 * rand().powi(4);
        Instance::new(0x75cfeb)
            .material(pearl)
            .at(x, y, z)
            .scale(s, s, s)
    });
    let world = Lagoon { school, finish };
    world.update(&mut app, 0., 1.6, 0., 0., 1.);
    Ok((app, world))
}

impl Lagoon {
    pub fn finish(&self, app: &mut App, metal: f32, rough: f32, sun: f32) {
        let m = app.material(self.finish);
        m.metallic = metal;
        m.roughness = rough;
        app.lighting.sun.intensity = sun;
    }

    pub fn update(&self, app: &mut App, t: f32, aspect: f32, yaw: f32, pitch: f32, zoom: f32) {
        let a = (1.5 / aspect).max(1.);
        let target = Vec3::new(if aspect < 1. { 0. } else { 0.62 }, 0., 0.);
        let (sy, cy) = yaw.sin_cos();
        let (sp, cp) = pitch.sin_cos();
        app.camera.target = target;
        app.camera.fov_y = 2. * (0.357 * a / zoom).atan();
        app.camera.eye = target + Vec3::new(sy * cp, sp, cy * cp) * 9.;
        app.object(self.school[0])
            .set_position(
                -0.34 + (0.36 * t).sin() * 0.28,
                0.03 + (0.84 * t).sin() * 0.12,
                0.25,
            )
            .set_rotation(
                0.02,
                0.22 + 0.15 * (0.75 * t).sin(),
                -0.07 + 0.035 * t.sin(),
            );
        app.object(self.school[1])
            .set_position(
                -3.7 - (0.43 * t).sin() * 0.65,
                -2.18 + (t * 0.71).cos() * 0.2,
                -3.5,
            )
            .set_rotation(0., 0.26 + 0.12 * t.sin(), 0.05);
        app.object(self.school[2])
            .set_position(
                3.1 - (0.36 * t).cos() * 0.44,
                1.81 + (t * 1.2).cos() * 0.16,
                -2.9,
            )
            .set_rotation(0., 0.24 - 0.25 * t.cos(), -0.15);
    }
}
