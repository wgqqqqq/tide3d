//! Shared by the window, WebGPU canvas and headless validation.
use tide3d::{
    Frame, Vec3,
    mesh::{MeshRenderer, PerspectiveCamera},
    wgpu,
};
use tide3d_gltf::Model;

pub fn camera(yaw: f32, pitch: f32, zoom: f32, aspect: f32) -> PerspectiveCamera {
    let fov_y = 34_f32.to_radians();
    let half_height = 2.15_f32.max(3.45 / aspect);
    let distance = (half_height / (0.5 * fov_y).tan() + 0.25) / zoom.clamp(0.65, 1.85);
    let (sy, cy) = yaw.sin_cos();
    let (sp, cp) = pitch.clamp(-1.4, 1.4).sin_cos();
    let target = Vec3::new(0.06, 0.10, 0.);
    PerspectiveCamera {
        eye: target + distance * Vec3::new(sy * cp, sp, cy * cp),
        target,
        fov_y,
        near: 0.05,
        far: 150.,
    }
}

pub struct Reef {
    pub model: Model,
    pub renderer: MeshRenderer,
}
impl Reef {
    pub fn new(device: &wgpu::Device, queue: &wgpu::Queue, glb: &[u8]) -> Result<Self, String> {
        let model = Model::from_glb(glb)?;
        let mut renderer = MeshRenderer::new(device);
        renderer.upload(device, queue, model.meshes())?;
        Ok(Self { model, renderer })
    }
    pub fn draw(
        &mut self,
        frame: Frame<'_>,
        seconds: f32,
        yaw: f32,
        pitch: f32,
        zoom: f32,
    ) -> Result<(), String> {
        self.model.sample(seconds)?;
        self.renderer.update(frame.queue, self.model.meshes())?;
        let (w, h) = frame.size;
        self.renderer
            .draw(frame, &camera(yaw, pitch, zoom, w as f32 / h as f32));
        Ok(())
    }
}
