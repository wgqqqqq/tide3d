//! webgpu_lights_dynamic. The default two animated point sources and 50 PBR materials.
use super::advanced::Random;
use std::f32::consts::{PI, TAU};
use tide3d::{gltf::Model, prelude::*};

struct Orbit {
    angle: f32,
    radius: f32,
    height: f32,
    speed: f32,
    tint: u32,
}
pub struct Lights {
    markers: NodeId,
    orbits: Vec<Orbit>,
}

fn hsl(h: f32, s: f32, l: f32) -> [f32; 3] {
    [0., 8., 4.].map(|k| {
        let k = (k + 12. * h) % 12.;
        l - s * l.min(1. - l) * (k - 3.).min(9. - k).clamp(-1., 1.)
    })
}
fn srgb(rgb: [f32; 3]) -> u32 {
    rgb.into_iter().fold(0, |hex, c| {
        let x = if c <= 0.0031308 {
            12.92 * c
        } else {
            1.055 * c.powf(1. / 2.4) - 0.055
        };
        (hex << 8) | (x * 255.).round() as u32
    })
}
pub fn create(bytes: &[u8]) -> Result<(App, Lights), String> {
    let mut app = App::new();
    app.camera = PerspectiveCamera::new(50., 0.1, 200.)
        .at(0., 15., 30.)
        .looking_at(0., 2., 0.);
    app.background = 0;
    app.lighting = Lighting::dark();
    app.add_light(AmbientLight::new(0x404040, 0.5 / PI))?;
    let mut rng = Random::default();
    let mut f = || rng.next() as f32;
    let materials: Vec<_> = (0..50)
        .map(|i| {
            let rgb = hsl(i as f32 / 50., 0.6 + f() * 0.4, 0.35 + f() * 0.3);
            app.add_material(
                StandardMaterial::new()
                    .linear_color(rgb)
                    .roughness(f())
                    .metallic(f()),
            )
        })
        .collect();
    let mut shapes = Model::from_glb(bytes)?.into_meshes().into_iter();
    let floor = app.add_mesh("floor", shapes.next().ok_or("Missing floor")?)?;
    app.object(floor).set_rotation(-PI / 2., 0., 0.);
    let id = app.model_material(floor, 0).unwrap();
    *app.material(id) = StandardMaterial::new().color(0x444444).roughness(0.8);
    let mut rings: [Vec<Instance>; 5] = Default::default();
    for i in 0..100 {
        let ring = (i / 10) as f32;
        let angle = (i % 10) as f32 * TAU / 10. + ring * 0.3;
        let r = 6. + ring * 4.;
        let pos = Vec3::new(angle.cos() * r, 0.7 + f() * 2., angle.sin() * r);
        let transform = Mat4::from_translation(pos)
            * Mat4::from_rotation_x(f() * PI)
            * Mat4::from_rotation_y(f() * PI);
        rings[i % 5].push(
            Instance::new(0xffffff)
                .transformed(transform)
                .material(materials[i % 50]),
        );
    }
    for (i, batch) in rings.iter().enumerate() {
        let root = app.add_mesh(
            &format!("shape-{i}"),
            shapes.next().ok_or("Missing ring mesh")?,
        )?;
        app.set_mesh_instances(root, batch)?;
    }
    let center = app.add_mesh("center", shapes.next().ok_or("Missing center")?)?;
    app.object(center).set_position(0., 2., 0.);
    let id = app.model_material(center, 0).unwrap();
    *app.material(id) = StandardMaterial::new().roughness(0.1).metallic(0.9);
    let markers = app.add_mesh("markers", shapes.next().ok_or("Missing marker")?)?;
    let id = app.model_material(markers, 0).unwrap();
    *app.material(id) = StandardMaterial::new().unlit();
    let mut orbits = vec![];
    for _ in 0..2 {
        let tint = srgb(hsl(f(), 0.8, 0.5));
        app.add_light(PointLight::new(tint, 1000.))?;
        orbits.push(Orbit {
            angle: f() * TAU,
            radius: 5. + f() * 20.,
            height: 1. + f() * 6.,
            speed: 0.2 + f() * 0.8,
            tint,
        });
    }
    Ok((app, Lights { markers, orbits }))
}
impl Lights {
    pub fn frame(&self, app: &mut App, tick: u32) {
        let mut markers = [Instance::new(0xffffff); 2];
        for (i, o) in self.orbits.iter().enumerate() {
            let a = tick as f32 / 60. * o.speed + o.angle;
            let p = Vec3::new(
                a.cos() * o.radius,
                o.height + (a * 2.).sin() * 0.5,
                a.sin() * o.radius,
            );
            app.lighting.points[i].position = p;
            markers[i] = Instance::new(o.tint).at(p.x, p.y, p.z);
        }
        app.set_mesh_instances(self.markers, &markers).unwrap();
    }
}
