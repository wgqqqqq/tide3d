use tide3d::{Camera, Scene, Vec3};

pub const FINISH: &str = include_str!("coast.wgsl");
pub fn island() -> Scene {
    Scene::from_three_json(include_bytes!("../data/scene.json")).expect("island fixture")
}
pub fn camera(yaw: f32, zoom: f32) -> Camera {
    let target = Vec3::new(0., 3.15, 0.);
    let offset = tide3d::Quat::from_rotation_y(yaw) * Vec3::new(16., 18., 28.);
    Camera {
        eye: target + offset,
        target,
        half_width: 8.5 / zoom,
        half_height: 7.08 / zoom,
        near: 0.1,
        far: 110.,
    }
}
