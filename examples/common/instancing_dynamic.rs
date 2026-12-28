//! Port of webgl_instancing_dynamic. A fixed seed and analytic timeline allow random access.
use tide3d::prelude::*;

pub struct Field {
    batch: NodeId,
    seeds: Vec<(f32, u32)>,
}

pub fn create(texture: Texture) -> (App, Field) {
    let mut app = App::new();
    app.background = 0xadd8e6;
    app.set_texture(Geometry::Box, texture);
    let mat = app.add_material(StandardMaterial::new().roughness(1.));
    // Approximate RoomEnvironment with a diffuse sky and a broad overhead key.
    app.lighting.ambient = AmbientLight::new(0xffffff, 0.75);
    app.lighting.sun = SunLight::new(0xffffff, 2.25).from(0.2, 1., 0.1);
    let mut state = 0x12345678_u32;
    let mut random = || {
        state = state.wrapping_mul(1664525).wrapping_add(1013904223);
        f64::from(state) / 4294967296.
    };
    let mut seeds = Vec::with_capacity(10000);
    let batch = app.add_instances(Geometry::Box, 10000, |_| {
        // HSL with hue 1, lightness >= 0.5, converted from linear working RGB to sRGB.
        let s = 0.5 + 0.5 * random();
        let l = 0.5 + 0.5 * random();
        let byte = |v: f64| {
            let c = if v <= 0.0031308 {
                v * 12.92
            } else {
                1.055 * v.powf(1. / 2.4) - 0.055
            };
            (255. * c).round() as u32
        };
        let tint = (byte(l + s * (1. - l)) << 16) | (byte(l - s * (1. - l)) * 257);
        seeds.push((random() as f32, tint));
        Instance::new(tint & 0x00ffff)
            .scale(1., 2., 1.)
            .material(mat)
    });
    (app, Field { batch, seeds })
}

impl Field {
    pub fn frame(&self, app: &mut App, t: f32) {
        let (x, z) = (t / 4.).sin_cos();
        let y = (t / 2.).cos();
        app.camera = PerspectiveCamera::new(60., 0.1, 100.)
            .at(x * 10., 8. + 2. * y, z * 10.)
            .looking_at(-8. * x, 0., -8. * y);
        let colors = [0x00ffff, 0xffff00, 0xff00ff];
        let cycle = (t / 3.).floor() as usize;
        let radius = 75. * (1. - ((t % 3.).min(2.) * std::f32::consts::FRAC_PI_4).cos());
        let mut batch = app.instanced(self.batch);
        for (i, &(seed, tint)) in self.seeds.iter().enumerate() {
            let x = 49.5 - (i / 100) as f32;
            let z = 49.5 - (i % 100) as f32;
            let h = (2. * t + 3. * seed).sin().abs();
            let step = if cycle == 0 || Vec3::new(x, h, z).length() <= radius {
                cycle
            } else {
                cycle - 1
            };
            batch
                .set_position_at(i, x, h, z)
                .set_color_at(i, tint & colors[step % 3]);
        }
    }
}
