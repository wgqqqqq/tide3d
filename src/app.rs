//! High-level scene API shared by embedded and standalone hosts.
//! Creating an App never opens a window or allocates a device.
use crate::{
    AmbientLight, Frame, Geometry, GeometryCache, Instance, InstancesMut, Lighting, MaterialId,
    NodeId, Object, ObjectMut, PointLight, Scene, SpotLight, StandardMaterial, SunLight, Vec3,
    driven::{DrawStats, DrivenRenderer, Key, SyncStats},
    lighting::{MAX_MATERIALS, MAX_POINT_LIGHTS},
    mesh::PerspectiveCamera,
    wgpu,
};

#[cfg(all(feature = "app", not(any(target_os = "android", target_os = "ios"))))]
mod host;

mod adaptive;
mod bridge;
pub use adaptive::RenderMode;
pub use bridge::BatchRenderer;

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

/// Add a sun, ambient light or local light with the same method.
pub enum Light {
    Ambient(AmbientLight),
    Sun(SunLight),
    Point(PointLight),
    Spot(SpotLight),
}
impl From<AmbientLight> for Light {
    fn from(v: AmbientLight) -> Self {
        Self::Ambient(v)
    }
}
impl From<SunLight> for Light {
    fn from(v: SunLight) -> Self {
        Self::Sun(v)
    }
}
impl From<PointLight> for Light {
    fn from(v: PointLight) -> Self {
        Self::Point(v)
    }
}

impl From<SpotLight> for Light {
    fn from(v: SpotLight) -> Self {
        Self::Spot(v)
    }
}

/// A scene, a perspective camera and a few rendering preferences.
/// The camera looks at the origin, with +Y up. Colors are 0xRRGGBB in sRGB.
pub struct App {
    pub scene: Scene,
    /// Optional paged height field shared by all scene views.
    pub terrain: Option<crate::Terrain>,
    pub input: crate::gameplay::Input,
    pub camera: PerspectiveCamera,
    pub background: u32,
    pub fog: Option<crate::Fog>,
    /// Permit GPU visibility. False forces direct draws. Setting this back to
    /// true restores auto selection or a prior explicit GPU request.
    /// Use [Self::set_render_mode] to explicitly select or reset the policy.
    pub gpu_driven: bool,
    force_gpu: bool,
    /// Request current-frame Hi-Z for eligible opaque single-mesh batches.
    /// Defaults to off. Inspect SceneRenderer::frame_graph for the chosen path.
    pub occlusion_culling: bool,
    /// Select ordered meshlets for eligible opaque scenes. Off by default.
    pub meshlets: bool,
    /// Directional shadows from ordinary opaque geometry, centered on the camera target.
    pub shadows: bool,
    /// One to three nested maps around the camera target. Outer coverage is shadow_radius.
    pub shadow_cascades: u32,
    /// Optional prefiltered image-based light for standard materials.
    pub environment: Option<crate::Environment>,
    /// Half-width of the shadow coverage in world units.
    pub shadow_radius: f32,
    /// Optional linear HDR effects and final display transform.
    pub post: crate::PostProcess,
    /// Use a second level of GPU prefix sums above 32,768 instances per batch.
    /// Profile the tradeoff with cargo tide bench million before enabling it.
    pub hierarchical_scan: bool,
    /// Approximate projected diameter in pixels. Zero disables low detail.
    pub lod_pixels: f32,
    pub title: String,
    pub lighting: Lighting,
    pub(crate) materials: Vec<StandardMaterial>,
    // Created only for settings used by BatchRenderer::render_three.
    three_palette: Option<Box<bridge::ThreePalette>>,
    maps: std::collections::BTreeMap<Geometry, std::sync::Arc<crate::Texture>>,
    #[cfg(feature = "models")]
    pub(crate) models: crate::models::Models,
    #[cfg(feature = "models")]
    pub(crate) crowds: Vec<crate::crowd::scene::Group>,
    /// Animation time in seconds. App::run updates it before the frame callback.
    /// GameLoop uses the fixed simulation clock. Override inside the callback
    /// for custom playback or set it yourself when rendering offscreen.
    #[cfg(feature = "models")]
    pub animation_time: f32,
}

impl Default for App {
    fn default() -> Self {
        Self {
            scene: Scene::new(),
            terrain: None,
            input: Default::default(),
            camera: PerspectiveCamera::default(),
            background: 0x101932,
            fog: None,
            gpu_driven: true,
            force_gpu: false,
            occlusion_culling: false,
            meshlets: false,
            shadows: false,
            shadow_cascades: 1,
            environment: None,
            shadow_radius: 24.,
            post: Default::default(),
            hierarchical_scan: false,
            lod_pixels: 28.,
            title: "Tide3D".into(),
            lighting: Lighting::default(),
            materials: Vec::new(),
            three_palette: None,
            maps: Default::default(),
            #[cfg(feature = "models")]
            models: Default::default(),
            #[cfg(feature = "models")]
            crowds: Vec::new(),
            #[cfg(feature = "models")]
            animation_time: 0.,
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
    /// A single node with many compact instance records. The callback runs
    /// only at insertion. Group transforms apply to all records.
    pub fn add_instances(
        &mut self,
        geometry: Geometry,
        count: usize,
        make: impl FnMut(usize) -> Instance,
    ) -> NodeId {
        self.scene.add_instances(geometry, count, make)
    }
    pub fn instanced(&mut self, id: NodeId) -> InstancesMut<'_> {
        self.scene.instanced(id)
    }

    /// Bind a top-left-origin sRGB RGBA8 map to all instances of a built-in shape.
    /// The map multiplies each material tint. GLB primitives keep their own maps.
    pub fn set_texture(
        &mut self,
        geometry: Geometry,
        texture: impl Into<std::sync::Arc<crate::Texture>>,
    ) {
        self.maps.insert(geometry, texture.into());
    }
    /// Restore the white fallback without rebuilding geometry or visibility.
    pub fn clear_texture(&mut self, geometry: Geometry) {
        self.maps.remove(&geometry);
    }

    /// Allocate a material shared by any number of objects in this app.
    /// Panics if the 255-entry palette is full. For imported data use try_add_material.
    pub fn add_material(&mut self, m: StandardMaterial) -> MaterialId {
        self.try_add_material(m).expect("material palette is full")
    }
    pub fn try_add_material(&mut self, m: StandardMaterial) -> Result<MaterialId, String> {
        if self.materials.len() >= MAX_MATERIALS {
            return Err(format!("At most {MAX_MATERIALS} materials per app"));
        }
        let id = MaterialId(self.materials.len() as u8);
        self.materials.push(m);
        Ok(id)
    }
    /// Edit all users of this material without touching any instance records.
    pub fn material(&mut self, id: MaterialId) -> &mut StandardMaterial {
        self.three_palette = None;
        &mut self.materials[id.0 as usize]
    }
    /// Set the ambient or directional light, or append a point light or spotlight.
    pub fn add_light(&mut self, light: impl Into<Light>) -> AppResult {
        match light.into() {
            Light::Sun(l) => self.lighting.sun = l,
            Light::Ambient(l) => self.lighting.ambient = l,
            Light::Point(_) | Light::Spot(_) if self.lighting.local_count() >= MAX_POINT_LIGHTS => {
                return Err(format!(
                    "At most {MAX_POINT_LIGHTS} point lights and spotlights combined"
                ));
            }
            Light::Point(l) => self.lighting.points.push(l),
            Light::Spot(l) => self.lighting.spots.push(l),
        }
        Ok(())
    }
    /// Hand the frame loop to Tide3D. In the browser this schedules startup
    /// asynchronously on the first canvas. The callback runs before each draw.
    #[cfg(all(feature = "app", not(any(target_os = "android", target_os = "ios"))))]
    pub fn run(self, mut update: impl FnMut(&mut App, Time) + 'static) -> AppResult {
        host::run(
            self,
            move |app, time| {
                #[cfg(feature = "models")]
                {
                    app.animation_time = time.elapsed;
                }
                update(app, time);
            },
            true,
        )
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
    #[cfg(feature = "models")]
    pub(crate) pages: crate::virtual_geometry::PageCache,
    pub(crate) renderer: DrivenRenderer,
    geometry: GeometryCache,
    versions: std::collections::BTreeMap<Geometry, (usize, u64)>,
    #[cfg(feature = "models")]
    model_revision: u64,
    synced: Option<(usize, u64)>,
    selector: adaptive::Selector,
    request_grouped: bool,
    sync: SyncStats,
    uniform_bytes: usize,
}

impl SceneRenderer {
    pub fn new(device: &wgpu::Device) -> Self {
        let mut renderer = DrivenRenderer::new(device);
        renderer.set_visibility_cache(true);
        Self {
            renderer,
            #[cfg(feature = "models")]
            pages: Default::default(),
            geometry: GeometryCache::default(),
            versions: Default::default(),
            #[cfg(feature = "models")]
            model_revision: 0,
            synced: None,
            selector: adaptive::Selector::default(),
            request_grouped: false,
            sync: Default::default(),
            uniform_bytes: 0,
        }
    }

    /// Set false if the host sometimes discards a recorded frame.
    pub fn set_visibility_cache(&mut self, enabled: bool) {
        self.renderer.set_visibility_cache(enabled)
    }
    /// Request a shared visibility dispatch even below the automatic threshold.
    /// False releases the request. Use [RenderMode::GpuDriven] with false to
    /// benchmark per-batch visibility independently of Auto.
    pub fn set_grouped_culling(&mut self, enabled: bool) {
        self.request_grouped = enabled;
    }
    /// Stages, depth-only draw overhead and the effective occlusion mode.
    pub fn frame_graph(&self) -> crate::driven::FrameGraph {
        self.renderer.frame_graph()
    }
    /// Whether the last draw used the shared visibility commands.
    pub fn grouped_culling_active(&self) -> bool {
        self.renderer.grouped_culling_active()
    }
    /// Bytes uploaded to the grouped bounds table by the last draw.
    pub fn grouped_upload_bytes(&self) -> usize {
        self.renderer.grouped_upload_bytes()
    }
    /// Batches that needed a fresh GPU visibility list this frame.
    pub fn classified_batches(&self) -> usize {
        self.renderer.classified_batches()
    }

    /// Record the scene on the supplied encoder. Submit before reusing this view.
    pub fn render(&mut self, mut frame: Frame<'_>, app: &mut App) -> AppResult {
        app.camera.validate()?;
        if !app.lod_pixels.is_finite() || app.lod_pixels < 0. {
            return Err("LOD threshold must be a finite non-negative pixel diameter".into());
        }
        self.renderer.set_view(&frame, app)?;
        self.renderer.set_occlusion_culling(app.occlusion_culling);
        self.renderer.set_hierarchical_scan(app.hierarchical_scan);
        self.renderer.set_background(app.background);
        self.renderer.set_lod_pixels(app.lod_pixels);
        let revision = app.scene.revision();
        self.sync = SyncStats::default();
        self.uniform_bytes =
            self.renderer
                .set_lighting(frame.queue, &app.lighting, &app.materials)?;
        let dirty = self.synced != Some(revision);
        #[cfg(feature = "models")]
        let dirty = dirty || app.models.revision != self.model_revision;
        if dirty {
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
                let changes = self
                    .versions
                    .get(&key)
                    .filter(|(id, _)| same_scene && *id == revision.0)
                    .and_then(|(_, prev)| batch.changes_since(*prev));
                self.sync.add(self.renderer.sync_key(
                    frame.device,
                    frame.queue,
                    Key::Shape(key),
                    &batch.instances,
                    changes,
                )?);
                self.versions.insert(key, version);
            }
            if !same_scene {
                for &key in self.versions.keys() {
                    if !batches.iter().any(|b| b.geometry == key) {
                        self.renderer.sync(frame.device, frame.queue, key, &[])?;
                    }
                }
            }
            #[cfg(feature = "models")]
            self.sync.add(app.models.sync(
                &mut app.scene,
                &mut self.renderer,
                frame.device,
                frame.queue,
            )?);
            #[cfg(feature = "models")]
            {
                self.model_revision = app.models.revision;
            }
            self.synced = Some(revision);
        }
        #[cfg(feature = "models")]
        self.sync
            .add(self.pages.prepare(app, &mut self.renderer, &frame)?);
        // Include the current frame's model and page swaps in the budget.
        self.selector
            .apply(&mut self.renderer, app, self.request_grouped);
        // A map can change independently of the scene journal, even on a still frame.
        self.renderer
            .sync_maps(frame.device, frame.queue, &app.maps)?;
        self.renderer.prepare_post(&mut frame, app.post)?;
        #[cfg(feature = "models")]
        self.renderer
            .crowds
            .prepare(app, &frame, crate::driven::SAMPLES)?;
        self.renderer
            .prepare_clusters(frame.device, app, &mut self.geometry);
        self.renderer
            .prepare_terrain(&frame, app.terrain.as_ref())?;
        self.renderer.draw(frame, &app.camera);
        Ok(())
    }

    /// Copy eight u32 words to a host diagnostic buffer. The first five are
    /// DrawIndexedIndirectArgs, followed by visible cells, refined cells and
    /// visible fine meshlets. Returns false if no indirect terrain ran.
    pub fn copy_terrain_counts(
        &self,
        encoder: &mut wgpu::CommandEncoder,
        dst: &wgpu::Buffer,
    ) -> bool {
        self.renderer.copy_terrain_counts(encoder, dst)
    }

    pub fn stats(&self) -> DrawStats {
        self.renderer.stats()
    }
    pub fn gpu_driven(&self) -> bool {
        self.renderer.gpu_driven()
    }
    /// Instance bytes sent by the last render, excluding geometry and uniforms.
    pub fn uploaded_bytes(&self) -> usize {
        self.sync.bytes
    }
    /// CPU records examined and instance bytes uploaded by the last render.
    pub fn sync_stats(&self) -> SyncStats {
        self.sync
    }
    /// Uniform bytes uploaded for lights and materials, excluding the camera.
    pub fn lighting_bytes(&self) -> usize {
        self.uniform_bytes
    }
    /// One index count per ordinary color batch in upload order on the meshlet path.
    pub fn copy_meshlet_counts(
        &self,
        encoder: &mut wgpu::CommandEncoder,
        dst: &wgpu::Buffer,
    ) -> bool {
        self.renderer.copy_meshlet_counts(encoder, dst)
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
