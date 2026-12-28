//! Port of webgl_geometry_cube. Texture decode and frame scheduling belong to the host.
use tide3d::prelude::*;

pub fn create(texture: Texture) -> (App, NodeId) {
    let mut app = App::new();
    app.background = 0;
    app.camera = PerspectiveCamera::new(70., 0.1, 100.).at(0., 0., 2.);
    app.set_texture(Geometry::Box, texture);
    let basic = app.add_material(StandardMaterial::new().unlit());
    let cube = app.add(Object::cube(0xffffff).material(basic));
    (app, cube)
}

pub fn frame(app: &mut App, cube: NodeId, tick: u32) {
    let n = tick as f32;
    app.object(cube).set_rotation(n * 0.005, n * 0.01, 0.);
}
