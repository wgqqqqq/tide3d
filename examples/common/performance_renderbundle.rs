//! webgpu_performance_renderbundle, default static bundle and orbit.
use super::advanced::Random;
use std::f32::consts::{PI, TAU};
use tide3d::{gltf::Model, prelude::*};

pub fn create(bytes: &[u8]) -> Result<App, String> {
    let mut app = App::new();
    app.camera = PerspectiveCamera::new(70., 1., 100.).at(0., 0., 50.);
    app.background = 0xc1c1c1;
    app.lighting = Lighting::dark();
    app.add_light(SunLight::new(0xffffff, 3.4).from(0., 1., 0.))?;
    let toon = app.add_material(StandardMaterial::new().toon());
    let shapes = Model::from_glb(bytes)?.into_meshes();
    let mut batches = vec![Vec::new(); shapes.len()];
    let mut rng = Random::default();
    for i in 0..4010 {
        let (index, color) = if i < 4000 {
            (i % shapes.len(), (rng.next() * 16777215.) as u32)
        } else {
            (0, 0xffffff)
        };
        let mut f = || rng.next() as f32;
        let position = Vec3::new(f(), f(), f()) * 80. - 40.;
        let rotation = Mat4::from_rotation_x(f() * TAU)
            * Mat4::from_rotation_y(f() * TAU)
            * Mat4::from_rotation_z(f() * TAU);
        let scale = 0.35 + f() * 0.5;
        // The static variant still seeds rotation speeds in the upstream loop.
        let _speeds = [f(), f(), f()];
        let matrix = Mat4::from_translation(position) * rotation;
        batches[index].push(
            Instance::new(color)
                .scale(scale, scale, scale)
                .transformed(matrix)
                .material(toon),
        );
    }
    for (i, mesh) in shapes.into_iter().enumerate() {
        let root = app.add_mesh(&format!("geometry-{i}"), mesh)?;
        app.set_mesh_instances(root, &batches[i])?;
    }
    Ok(app)
}

pub fn frame(app: &mut App, tick: u32) {
    let a = -(tick as f32) * PI / 1800.;
    app.camera.eye = Vec3::new(50. * a.sin(), 0., 50. * a.cos());
}
