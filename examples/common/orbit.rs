//! A deterministic model. Nothing here depends on a host or graphics API.
use std::f32::consts::TAU;
use tide3d::prelude::*;

struct Seed(u32);
impl Seed {
    fn next(&mut self) -> f32 {
        self.0 = self.0.wrapping_mul(1664525).wrapping_add(1013904223);
        (self.0 >> 8) as f32 / 16777216.
    }
    fn pick(&mut self, colors: &[u32]) -> u32 {
        colors[(self.next() * colors.len() as f32) as usize]
    }
}

pub fn system(total: usize) -> App {
    let mut app = App::new();
    app.title = "Tide3D  /  Orbit".into();
    app.background = 0x080f23;
    app.camera = PerspectiveCamera::new(36., 0.05, 240.);
    app.lod_pixels = 24.;
    let mut rng = Seed(963);
    let axis = app.add(Object::group().named("Equator").rotate(0., 0., 0.29));
    // A warm gas giant built from thin bands of cloud.
    let palette = [
        0xe35639, 0xf9834a, 0xff9a55, 0xffb45e, 0xffc675, 0xffdb9c, 0xffd198,
    ];
    let bands = 112;
    for i in 0..bands {
        let t = (i as f32 + 0.5) / bands as f32;
        let y = t * 2. - 1.;
        let width = 3.32 * (1. - y * y).sqrt();
        let layer = (3.2
            + 1.5 * (t * 47.).sin()
            + 1.1 * (t * 81.).sin()
            + 0.6 * (t * 154.).cos()
            + 0.6 * rng.next())
        .clamp(0., 6.) as usize;
        app.add_to(
            axis,
            Object::cylinder(palette[layer]).at(0., y * 1.54, 0.).scale(
                width,
                3.09 / bands as f32,
                width,
            ),
        );
    }
    // Use a small fraction of curved geometry to make the LOD control visible.
    let lanes = [
        (2.12, 2.32, 0.047),
        (2.36, 2.49, 0.051),
        (2.52, 3.21, 0.072),
        (3.24, 3.30, 0.045),
        (3.48, 3.95, 0.054),
        (4.07, 4.32, 0.044),
        (4.49, 4.53, 0.039),
    ];
    let ice = [0x93c1da, 0x5a8ab7, 0xdff8ff, 0xaddef3, 0x78a2d3];
    let sun = [0xd8805b, 0xf9beb2, 0xf9e2c6, 0xffb777, 0xad6852];
    let rocks = total / 3;
    for i in 0..rocks {
        let lane = rng.pick(&[0, 1, 2, 2, 2, 2, 3, 4, 4, 4, 5, 6]) as usize;
        let (inner, outer, scale) = lanes[lane];
        let radius = inner + (outer - inner) * rng.next();
        let (s, c) = (TAU * rng.next()).sin_cos();
        let size = scale * (0.34 + 1.15 * rng.next().powi(2));
        let color = rng.pick(if lane == 0 || lane == 3 || lane == 5 {
            &sun
        } else {
            &ice
        });
        let shape = if i % 12 == 0 {
            Geometry::Sphere
        } else {
            Geometry::Box
        };
        app.add_to(
            axis,
            Object::new(shape, color)
                .at(radius * c, (rng.next() - 0.5) * 0.105, radius * s)
                .scale(size, size * 0.75, size * 1.35)
                .rotate(rng.next(), rng.next() * TAU, rng.next()),
        );
    }
    for (x, y, z, r, color) in [
        (-3.1, 1.45, -0.2, 0.63, 0xa3e6e9),
        (2.9, -0.97, 1.8, 0.39, 0xffcba2),
        (2.78, 1.71, -2.1, 0.22, 0xe6d4b3),
    ] {
        app.add(Object::sphere(color).at(x, y, z).scale(r, r, r));
    }
    // A sphere of stars around the camera. Most are outside the frustum.
    for _ in bands + rocks + 3..total {
        let a = TAU * rng.next();
        let y = 2. * rng.next() - 1.;
        let w = (1. - y * y).sqrt();
        let radius = 45. + 36. * rng.next();
        let size = radius * (0.00038 + 0.0013 * rng.next().powi(4));
        let color = rng.pick(&[0x506282, 0x819ec2, 0x506ea0, 0xffddab, 0xadc0e2, 0xa6def2]);
        app.add(
            Object::cube(color)
                .at(radius * w * a.cos(), radius * y, radius * w * a.sin())
                .scale(size, size, size),
        );
    }
    orbit(&mut app, 0., 0.32, 1., 1.6);
    app
}

pub fn orbit(app: &mut App, yaw: f32, pitch: f32, zoom: f32, aspect: f32) {
    let (s, c) = yaw.sin_cos();
    let (sp, cp) = pitch.sin_cos();
    let distance = 11.2 / zoom;
    app.camera.eye = Vec3::new(s * cp, sp, c * cp) * distance;
    // On tall displays widen the vertical FOV instead of clipping both rings.
    app.camera.fov_y = 2. * ((18f32.to_radians()).tan() * (1.39 / aspect).max(1.)).atan();
}
