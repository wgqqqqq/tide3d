//! High-level scene API shared by embedded and standalone hosts.
//! Creating an App never opens a window or allocates a device.
use crate::{
    Frame, Geometry, GeometryCache, NodeId, Object, ObjectMut, Scene, Vec3,
    driven::{DrawStats, DrivenRenderer},
    mesh::PerspectiveCamera,
    wgpu,
};

#[cfg(all(feature = "app", not(any(target_os = "android", target_os = "ios"))))]
mod host;

pub type AppResult = Result<(), String>;

/// Timing and viewport information for the current frame, before drawing.
#[derive(Clone, Copy, Debug)]
pub struct Time {
    /// Elapsed animation time in seconds.
    pub elapsed: f32,
    /// Seconds since the previous frame, capped at 0.1. Zero on the first frame.
    pub delta: f32,
    /// Current viewport width divided by height.
    pub aspect: f32,
}

impl Default for Time {
    fn default() -> Self {
        Self {
            elapsed: 0.,
            delta: 0.,
            aspect: 1.,
        }
    }
}

/// A scene, a perspective camera and a few rendering preferences.
/// The camera looks at the origin, with +Y up. Colors are 0xRRGGBB in sRGB.
pub struct App {
    pub scene: Scene,
    pub camera: PerspectiveCamera,
    pub background: u32,
    pub gpu_driven: bool,
    /// Approximate projected diameter in pixels. Zero disables low detail.
    pub lod_pixels: f32,
    pub title: String,
}

impl Default for App {
    fn default() -> Self {
        Self {
            scene: Scene::new(),
            camera: PerspectiveCamera::default(),
            background: 0x101932,
            gpu_driven: true,
            lod_pixels: 28.,
            title: "Tide3D".into(),
        }
    }
}
impl Default for PerspectiveCamera {
    fn default() -> Self {
        Self {
            eye: Vec3::new(1.7, 1.2, 2.8),
            target: Vec3::ZERO,
            fov_y: 42f32.to_radians(),
            near: 0.05,
            far: 1000.,
        }
    }
}

impl PerspectiveCamera {
    /// Vertical field of view in degrees, as in three.js. Aspect follows the target.
    pub fn new(vertical_degrees: f32, near: f32, far: f32) -> Self {
        Self {
            fov_y: vertical_degrees.to_radians(),
            near,
            far,
            ..Self::default()
        }
    }
    pub fn at(mut self, x: f32, y: f32, z: f32) -> Self {
        self.eye = Vec3::new(x, y, z);
        self
    }
    pub fn looking_at(mut self, x: f32, y: f32, z: f32) -> Self {
        self.target = Vec3::new(x, y, z);
        self
    }
    fn validate(&self) -> AppResult {
        if !self.eye.is_finite()
            || !self.target.is_finite()
            || self.eye == self.target
            || !(0.0 < self.near
                && self.near < self.far
                && self.far.is_finite()
                && 0.0 < self.fov_y
                && self.fov_y < std::f32::consts::PI)
        {
            return Err("Invalid perspective camera. Use distinct eye and target, 0 < near < far and 0 < field of view < 180 degrees".into());
        }
        Ok(())
    }
}

impl App {
    pub fn new() -> Self {
        Self::default()
    }
    pub fn add(&mut self, object: Object) -> NodeId {
        self.scene.add(object)
    }
    pub fn add_to(&mut self, parent: NodeId, object: Object) -> NodeId {
        self.scene.add_to(parent, object)
    }
    pub fn object(&mut self, id: NodeId) -> ObjectMut<'_> {
        self.scene.object(id)
    }
    /// Hand the frame loop to Tide3D. In the browser this schedules startup
    /// asynchronously on the first canvas. The callback runs before each draw.
    #[cfg(all(feature = "app", not(any(target_os = "android", target_os = "ios"))))]
    pub fn run(self, update: impl FnMut(&mut App, Time) + 'static) -> AppResult {
        host::run(self, update, true)
    }
    /// Present a static scene. A resize or surface change refreshes the view.
    #[cfg(all(feature = "app", not(any(target_os = "android", target_os = "ios"))))]
    pub fn show(self) -> AppResult {
        host::run(self, |_, _| {}, false)
    }
}

/// One view per device. Scene edits are tracked by revision. Camera motion
/// changes only uniforms, leaving instance buffers and geometry on the GPU.
pub struct SceneRenderer {
    renderer: DrivenRenderer,
    geometry: GeometryCache,
    versions: std::collections::BTreeMap<Geometry, (usize, u64)>,
    synced: Option<(usize, u64)>,
    mode: Option<bool>,
    uploaded: usize,
}

impl SceneRenderer {
    pub fn new(device: &wgpu::Device) -> Self {
        Self {
            renderer: DrivenRenderer::new(device),
            geometry: GeometryCache::default(),
            versions: Default::default(),
            synced: None,
            mode: None,
            uploaded: 0,
        }
    }

    /// Record the scene on the supplied encoder. The caller owns submission.
    pub fn render(&mut self, frame: Frame<'_>, app: &mut App) -> AppResult {
        app.camera.validate()?;
        if !app.lod_pixels.is_finite() || app.lod_pixels < 0. {
            return Err("LOD threshold must be a finite non-negative pixel diameter".into());
        }
        self.renderer.set_background(app.background);
        self.renderer.set_lod_pixels(app.lod_pixels);
        if self.mode != Some(app.gpu_driven) {
            self.renderer.set_gpu_driven(app.gpu_driven);
            self.mode = Some(app.gpu_driven);
        }
        let revision = app.scene.revision();
        self.uploaded = 0;
        if self.synced != Some(revision) {
            // Invalidate first so a failed partial replacement can be retried
            // with either the previous scene or a corrected one.
            let same_scene = self.synced.is_some_and(|(id, _)| id == revision.0);
            self.synced = None;
            let batches = app.scene.batches();
            for batch in batches {
                let key = batch.geometry;
                let version = (revision.0, batch.revision());
                if let Some(previous) = self.versions.get(&key) {
                    if same_scene && *previous == version {
                        continue;
                    }
                } else {
                    let (high, low) = self.geometry.get(key);
                    self.renderer
                        .upload(frame.device, frame.queue, key, high, low)?;
                }
                self.uploaded +=
                    self.renderer
                        .sync(frame.device, frame.queue, key, &batch.instances)?;
                self.versions.insert(key, version);
            }
            if !same_scene {
                for &key in self.versions.keys() {
                    if !batches.iter().any(|b| b.geometry == key) {
                        self.renderer.sync(frame.device, frame.queue, key, &[])?;
                    }
                }
            }
            self.synced = Some(revision);
        }
        self.renderer.draw(frame, &app.camera);
        Ok(())
    }

    pub fn stats(&self) -> DrawStats {
        self.renderer.stats()
    }
    pub fn gpu_driven(&self) -> bool {
        self.renderer.gpu_driven()
    }
    /// Instance bytes sent by the last render, excluding geometry and uniforms.
    pub fn uploaded_bytes(&self) -> usize {
        self.uploaded
    }
    /// Optional instrumentation for hosts that want delayed visibility totals.
    pub fn copy_draw_counts(&self, encoder: &mut wgpu::CommandEncoder, dst: &wgpu::Buffer) -> bool {
        self.renderer.copy_draw_counts(encoder, dst)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn sane_defaults_and_degrees() {
        App::new().camera.validate().unwrap();
        let camera = PerspectiveCamera::new(60., 0.1, 100.)
            .at(0., 0., 4.)
            .looking_at(0., 0., 0.);
        camera.validate().unwrap();
        assert!((camera.fov_y - std::f32::consts::FRAC_PI_3).abs() < 1e-6);
        assert!(camera.looking_at(0., 0., 4.).validate().is_err());
        assert!(PerspectiveCamera::new(180., 0.1, 10.).validate().is_err());
        assert!(PerspectiveCamera::new(50., 1., 0.1).validate().is_err());
    }
}
