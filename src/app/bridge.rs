//! Render mesh batches from a host-owned scene graph, including JS bindings.
mod three;
pub(super) use three::materials::ThreePalette;

use super::{App, AppResult, DrivenRenderer, Frame, Instance, Key, Vec3, adaptive, wgpu};
use crate::{
    Mat4, Mesh,
    driven::{DrawStats, FrameGraph, SyncStats},
};

/// A retained renderer for external scene graphs. Each host-assigned ID
/// identifies an indexed mesh, a shared base-color map and a world-space
/// instance stream. Reuse it for the lifetime of one view.
pub struct BatchRenderer {
    renderer: DrivenRenderer,
    poses: crate::driven::pose::Poses,
    shades: crate::driven::shade::Shades,
    selector: adaptive::Selector,
    #[cfg(not(target_arch = "wasm32"))]
    three_mode: Option<adaptive::RenderMode>,
}

impl BatchRenderer {
    /// Replace the single projected spotlight image for this view.
    pub fn set_projector(&mut self, device: &wgpu::Device, view: wgpu::TextureView) {
        self.renderer.set_projector(device, view);
    }

    /// Temporarily borrow the projected image slot for a mirrored HDR camera.
    pub fn replace_projector(
        &mut self,
        device: &wgpu::Device,
        view: wgpu::TextureView,
    ) -> wgpu::TextureView {
        self.renderer.set_projector(device, view)
    }

    pub fn new(device: &wgpu::Device) -> Self {
        let mut renderer = DrivenRenderer::new(device);
        renderer.set_visibility_cache(true);
        renderer.set_lod_pixels(0.);
        Self {
            renderer,
            poses: Default::default(),
            shades: Default::default(),
            selector: Default::default(),
            #[cfg(not(target_arch = "wasm32"))]
            three_mode: match std::env::var("TIDE_RENDER_MODE").as_deref() {
                Ok("direct") => Some(adaptive::RenderMode::Direct),
                Ok("gpu") => Some(adaptive::RenderMode::GpuDriven),
                Ok("auto") => Some(adaptive::RenderMode::Auto),
                _ => None,
            },
        }
    }

    /// Upload once, or replace a changed mesh. Replacement clears its instances.
    pub fn upload(
        &mut self,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        id: u32,
        mesh: &Mesh,
    ) -> AppResult {
        self.upload_with_base(device, queue, id, mesh, None)
    }

    /// Optionally provide the sampled base image for a new mesh texture.
    /// Batches referring to that same Arc retain its sampler and mip levels.
    pub fn upload_with_base(
        &mut self,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        id: u32,
        mesh: &Mesh,
        base: Option<(wgpu::TextureView, wgpu::Sampler)>,
    ) -> AppResult {
        self.renderer
            .upload_key_with_base(device, queue, Key::External(id), mesh, mesh, base)?;
        self.poses.remove(id);
        self.shades.remove(id);
        Ok(())
    }

    /// Replace the base-color binding for an uploaded draw without auxiliary surface maps.
    /// The bind group keeps the supplied sampled view and filtering sampler alive.
    pub fn bind_sampled_base(
        &mut self,
        device: &wgpu::Device,
        id: u32,
        base: &wgpu::TextureView,
        sampler: &wgpu::Sampler,
    ) -> AppResult {
        self.renderer.bind_sampled_base(device, id, base, sampler)
    }

    /// Bind optional linear roughness, metalness and tangent-space normal views
    /// to a retained draw. Layout matches SurfaceMaps in driven/shading.wgsl.
    /// Replacing the geometry resets the draw to its base-color map.
    pub fn surface_maps(
        &mut self,
        device: &wgpu::Device,
        id: u32,
        maps: [Option<&wgpu::TextureView>; 3],
        params: &[f32; 36],
    ) -> AppResult {
        let mut extended = [0.; 48];
        extended[..36].copy_from_slice(params);
        self.surface_maps_with_emission(device, id, [maps[0], maps[1], maps[2], None], &extended)
    }

    /// As above, with an additional emission view in linear or sRGB format.
    /// The tail contains its UV transform and sampling controls (SurfaceMaps).
    pub fn surface_maps_with_emission(
        &mut self,
        device: &wgpu::Device,
        id: u32,
        maps: [Option<&wgpu::TextureView>; 4],
        params: &[f32; 48],
    ) -> AppResult {
        let mut extended = [0.; 60];
        extended[..48].copy_from_slice(params);
        extended[47] = 0.;
        self.surface_maps_with_occlusion(
            device,
            id,
            [maps[0], maps[1], maps[2], maps[3], None],
            &extended,
        )
    }

    /// Optional linear red-channel occlusion texture. Word 47 is the
    /// indirect light occlusion strength, 48..56 the UV transform and the last
    /// vector holds optional linear Phong specular RGB and one plus shininess.
    pub fn surface_maps_with_occlusion(
        &mut self,
        device: &wgpu::Device,
        id: u32,
        maps: [Option<&wgpu::TextureView>; 5],
        params: &[f32; 60],
    ) -> AppResult {
        let mut extended = [0.; 120];
        extended[..60].copy_from_slice(params);
        self.physical_maps(
            device,
            id,
            [
                maps[0], maps[1], maps[2], maps[3], maps[4], None, None, None, None,
            ],
            &extended,
        )
    }

    /// SurfaceMaps layout in driven/shading.wgsl. Slots 0, 1, 6, 7
    /// carry physical factors. Words 118, 119, 106, 107 respectively hold
    /// their masks. A mask has bit 13 set plus a nonempty set of roles.
    /// Bits 0..=12 in order: coat R, coat roughness G, specular intensity A,
    /// specular RGB, film R, film thickness G, sheen RGB, sheen roughness A,
    /// anisotropy RGB, transmission R, thickness G, roughness G, metalness B.
    /// Zero indicates no roles (ordinary roughness, metalness or Phong in
    /// the first two slots). A sampled extension slot must carry a mask.
    /// The SDK chooses sRGB views via bits 16, 17,
    /// 19, 20 of word 3. Direct Rust callers provide the selected views.
    /// Physical surfaces use word 56 for dispersion with Phong disabled (word 59 = 0).
    /// Word 57 selects double-sided glass (1) and two transparent draws (2).
    /// A negative sign reverses the winding for a mirrored model.
    /// Words 60..92 hold UV transforms, 92..108 the four physical controls.
    /// 108..112: film strength, IOR, minimum/maximum thickness in nm.
    /// 112..116: linear sheen RGB times intensity, sheen roughness.
    /// 116..120: anisotropy times (cos, sin) of rotation, two factor masks.
    pub fn physical_maps(
        &mut self,
        device: &wgpu::Device,
        id: u32,
        maps: [Option<&wgpu::TextureView>; 9],
        params: &[f32; 120],
    ) -> AppResult {
        if !params.iter().all(|x| x.is_finite()) {
            return Err("Non-finite surface parameters".into());
        }
        const TAG: u32 = 1 << 13;
        let mut assigned = 0;
        for (offset, active) in [(118, 15), (119, 23), (106, 71), (107, 79)] {
            let code = params[offset];
            if code == 0. {
                // Standard/Phong bindings retain their fixed first two
                // channels. Untagged extension textures used to mean glass.
                if offset < 108 && params[active] != 0. {
                    return Err("Missing physical factor mask. Update the SDK and host.".into());
                }
                continue;
            }
            if code.fract() != 0. || code <= TAG as f32 || code >= (2 * TAG) as f32 {
                return Err("Unknown physical factor mask".into());
            }
            let roles = code as u32 & (TAG - 1);
            if assigned & roles != 0 {
                return Err("Duplicate physical factor role".into());
            }
            assigned |= roles;
        }
        self.renderer.surface_maps(device, id, maps, params)
    }

    /// Update the active triangle list without re-uploading unchanged vertices.
    pub fn update_indices(
        &mut self,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        id: u32,
        indices: &[u32],
    ) -> AppResult {
        self.renderer.update_indices(device, queue, id, indices)
    }

    /// Submit a trusted, SDK-generated compute program and immutable inputs.
    /// Supply just the uniforms with an empty program to refresh the same mesh.
    #[allow(clippy::too_many_arguments)]
    pub fn shade(
        &mut self,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        id: u32,
        program: &str,
        rest: &[f32],
        uniforms: &[f32],
        pixels: &[u8],
    ) -> AppResult {
        self.renderer.shade(
            &mut self.shades,
            device,
            queue,
            id,
            program,
            rest,
            uniforms,
            pixels,
        )
    }

    /// Bind 16 floats per rest vertex (xyz, normal, uv, joints, weights).
    /// Subsequent frames send only the column-major joint palette.
    pub fn pose(
        &mut self,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        id: u32,
        rest: &[f32],
        bones: &[f32],
    ) -> AppResult {
        self.renderer
            .pose(&mut self.poses, device, queue, id, rest, bones)
    }

    /// Whether this mesh is uploaded, including empty and GPU-owned draws.
    pub fn contains(&self, id: u32) -> bool {
        self.renderer.has_key(Key::External(id))
    }

    /// Borrow the last accepted world transforms and packed colors for a draw.
    /// Replacing the geometry clears this snapshot. No GPU readback is involved.
    /// A planar stream expands a cached CPU copy only on explicit access.
    /// A GPU-owned [Self::resident_output] has no CPU snapshot and returns None.
    pub fn resident_instances(&self, id: u32) -> Option<&[Instance]> {
        self.renderer.external_instances(id)
    }

    /// Whether a non-empty GPU output fits the device limits. The host
    /// must also select an adapter with compute support for its producer.
    /// A direct draw does not require indirect draw support.
    pub fn supports_resident_output(&self, device: &wgpu::Device, count: usize) -> bool {
        DrivenRenderer::supports_resident_output(device, count)
    }

    /// Acquire the output of a host compute pass for an opaque instanced draw.
    /// Uses material slot zero. See [Self::resident_output_with_slot].
    pub fn resident_output(
        &mut self,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        id: u32,
        count: usize,
    ) -> Result<wgpu::Buffer, String> {
        self.resident_output_with_slot(device, queue, id, count, 0)
    }

    /// Call before each write, then encode the producer before rendering.
    /// Acquire once for multiple camera views of unchanged data. The buffer
    /// has STORAGE and VERTEX usage. Write exactly `count` consecutive 68-byte
    /// records (16 column-major world matrix floats followed by RGB8 and the
    /// same material slot byte). Capacity may exceed the active count.
    /// Transparent three.js batches use one geometry-center sort key.
    /// The producer is responsible for ordering instances within its draw.
    /// Empty the batch via [Self::sync] with an empty slice.
    ///
    /// The renderer invalidates visibility and discards any CPU or planar
    /// snapshot. There is no implicit readback. A subsequent sync, replacement
    /// or removal ends producer ownership. Do not write via stale handles.
    pub fn resident_output_with_slot(
        &mut self,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        id: u32,
        count: usize,
        slot: u32,
    ) -> Result<wgpu::Buffer, String> {
        self.renderer
            .resident_output(device, queue, id, count, slot)
    }

    /// Change transforms, colors or palette indices. Skip on camera-only frames.
    pub fn sync(
        &mut self,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        id: u32,
        instances: &[Instance],
    ) -> Result<SyncStats, String> {
        self.renderer
            .sync_key(device, queue, Key::External(id), instances, None)
    }

    /// Supply a complete world-space stream, writing only changed spans.
    /// On success the renderer takes ownership and returns its previous CPU
    /// vector in `instances`, even when no bytes changed. Refill it before
    /// the next call. Errors leave both vectors and the GPU stream intact.
    /// An empty input hides the draw and retains its GPU buffer for reuse.
    pub fn sync_owned(
        &mut self,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        id: u32,
        instances: &mut Vec<Instance>,
    ) -> Result<SyncStats, String> {
        self.renderer
            .sync_owned_external(device, queue, id, instances)
    }

    /// Apply sorted, unique matrix and sRGB edits to an ordinary resident draw.
    /// Each channel is indexed separately. Both may edit the same instance.
    /// The count and first material slot must still match the accepted draw.
    /// A planar stream or unordered edits require a full update and return
    /// `Ok(None)`. Invalid offsets or transforms leave the draw untouched.
    pub fn patch_instances(
        &mut self,
        queue: &wgpu::Queue,
        id: u32,
        count: usize,
        slot: u8,
        matrices: &[(usize, [f32; 16])],
        tints: &[(usize, [u8; 3])],
    ) -> Result<Option<SyncStats>, String> {
        self.renderer
            .patch_external(queue, id, count, slot, matrices, tints)
    }

    /// Upload one fully dynamic instance stream and exchange ownership of
    /// its CPU snapshot. On success `instances` contains the previous records
    /// (empty when switching from a compact planar stream).
    /// Clear it before refilling. A rejected update leaves both buffers intact.
    /// This bypasses the sparse diff and invalidates visibility every time.
    /// Use [Self::sync] for sparse changes and skip both for camera-only edits.
    pub fn sync_dense(
        &mut self,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        id: u32,
        instances: &mut Vec<Instance>,
    ) -> Result<SyncStats, String> {
        self.renderer
            .sync_dense_external(device, queue, id, instances)
    }

    /// Whether compact upright poses of this count fit the device. Callers
    /// can choose [Self::sync_dense] for smaller or unsupported workloads.
    pub fn supports_planar(&self, device: &wgpu::Device, count: usize) -> bool {
        self.renderer.supports_planar(device, count)
    }

    /// Upload [x, z, forward_x, forward_z] records for upright meshes facing
    /// local -Z. A single material slot and white tint apply to all records.
    /// Model expansion runs on the next draw's encoder, before visibility.
    /// An identical stream skips upload. Byte counts exclude configuration.
    pub fn sync_planar(
        &mut self,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        id: u32,
        poses: &[[f32; 4]],
        slot: u32,
    ) -> Result<SyncStats, String> {
        self.renderer.sync_planar(device, queue, id, poses, slot)
    }

    /// Like [Self::sync_planar], but keep the previous result on the GPU and
    /// send lossless changes where practical. The producer still supplies
    /// the complete current view. Render and submit each encoded frame in order.
    pub fn sync_planar_delta(
        &mut self,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        id: u32,
        poses: &[[f32; 4]],
        slot: u32,
    ) -> Result<SyncStats, String> {
        self.renderer
            .sync_planar_delta(device, queue, id, poses, slot)
    }

    /// Recycle pose storage across updates. On success the contents of
    /// `poses` are unspecified. Refill the vector before its next use.
    pub fn sync_planar_delta_owned(
        &mut self,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        id: u32,
        poses: &mut Vec<[f32; 4]>,
        slot: u32,
    ) -> Result<SyncStats, String> {
        self.renderer
            .sync_planar_delta_owned(device, queue, id, poses, slot)
    }

    /// Encode lossless planar edits in independent chunks. As with
    /// `sync_planar_delta_owned`, refill `poses` after every successful call.
    pub fn sync_planar_parallel_owned(
        &mut self,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        id: u32,
        poses: &mut Vec<[f32; 4]>,
        slot: u32,
    ) -> Result<SyncStats, String> {
        self.renderer
            .sync_planar_parallel_owned(device, queue, id, poses, slot)
    }

    /// Write a full pose stream and recycle storage across updates. On success the contents of
    /// `poses` are unspecified. Refill the vector before its next use.
    pub fn sync_planar_full_owned(
        &mut self,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        id: u32,
        poses: &mut Vec<[f32; 4]>,
        slot: u32,
    ) -> Result<SyncStats, String> {
        self.renderer
            .sync_planar_full_owned(device, queue, id, poses, slot)
    }

    /// Predict from resident samples and correct bit-exactly across updates. On success the contents of
    /// `poses` are unspecified. Refill the vector before its next use.
    pub fn sync_planar_motion_owned(
        &mut self,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        id: u32,
        poses: &mut Vec<[f32; 4]>,
        slot: u32,
    ) -> Result<SyncStats, String> {
        self.renderer
            .sync_planar_motion_owned(device, queue, id, poses, slot)
    }

    /// Start a non-interacting GPU flow. Each seed contains [x, z, vx, vz]
    /// in world units and units per second. Positions wrap inside the
    /// half-open [min_x, min_z, max_x, max_z] rectangle. Each axis uses
    /// 1/1024 units within +/-16384. Facing follows the seed velocity.
    /// Sync once, then advance the batch before rendering and submitting.
    pub fn sync_planar_flow(
        &mut self,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        id: u32,
        particles: &[[f32; 4]],
        bounds: [f32; 4],
        slot: u32,
    ) -> Result<SyncStats, String> {
        self.renderer
            .sync_planar_flow(device, queue, id, particles, bounds, slot)
    }

    /// Advance by 60 Hz steps, coalescing calls before a draw. Zero pauses.
    /// A clock beyond u32::MAX is rejected. No per-instance CPU work.
    pub fn advance_planar_flow(
        &mut self,
        queue: &wgpu::Queue,
        id: u32,
        steps: u32,
    ) -> Result<SyncStats, String> {
        self.renderer.step_planar_flow(queue, id, steps, false)
    }

    /// Restore the initial seed positions without re-uploading instances.
    pub fn restart_planar_flow(
        &mut self,
        queue: &wgpu::Queue,
        id: u32,
    ) -> Result<SyncStats, String> {
        self.seek_planar_flow(queue, id, 0)
    }

    /// Jump to an absolute tick. Forward seeks reuse the live GPU state.
    /// Backward seeks re-evaluate from immutable seeds.
    pub fn seek_planar_flow(
        &mut self,
        queue: &wgpu::Queue,
        id: u32,
        tick: u32,
    ) -> Result<SyncStats, String> {
        self.renderer.step_planar_flow(queue, id, tick, true)
    }

    /// Distinguish a queued GPU extrapolation from a static, unchanged pose stream.
    pub fn planar_prediction_pending(&self, id: u32) -> bool {
        self.renderer.planar_prediction_pending(id)
    }

    /// Optional diagnostic readback of two u32 indirect counts per active
    /// batch. Record immediately after render, before submitting the encoder.
    /// Returns false for a direct draw or an invalid destination.
    pub fn copy_draw_counts(&self, encoder: &mut wgpu::CommandEncoder, dst: &wgpu::Buffer) -> bool {
        self.renderer.copy_draw_counts(encoder, dst)
    }

    /// Drop the external scene's resident data without recompiling device pipelines.
    pub fn clear(&mut self, device: &wgpu::Device) {
        self.poses = Default::default();
        self.shades = Default::default();
        self.renderer.clear_external(device);
    }

    pub fn clear_projector(&mut self, device: &wgpu::Device) {
        self.renderer.clear_projector(device);
    }

    /// Cumulative probe work and current residency for this renderer.
    pub fn environment_stats(&self) -> crate::EnvironmentCacheStats {
        self.renderer.environment_stats()
    }

    /// Evict one probe revision. Its next use will upload it anew.
    pub fn release_environment(&mut self, device: &wgpu::Device, env: &crate::Environment) {
        self.renderer.release_environment(device, env);
    }

    pub fn clear_environment(&mut self, device: &wgpu::Device) {
        self.renderer.clear_environment(device);
    }

    /// Inspect the current host draw table, including hidden allocations.
    /// O(batches) only when requested. Clear starts a new reporting epoch.
    pub fn residency(&self) -> crate::driven::BatchResidency {
        self.renderer.external_residency()
    }

    pub fn remove(&mut self, id: u32) {
        self.poses.remove(id);
        self.shades.remove(id);
        self.renderer.remove_external(id);
    }

    /// Use the supplied world-to-clip matrix for both rasterization and culling.
    /// Depth is in 0..1. Only the palette, lighting, clear color, fog and render
    /// mode come from `settings`. Submit before recording the next frame.
    pub fn render(&mut self, frame: Frame<'_>, settings: &App, clip: Mat4, eye: Vec3) -> AppResult {
        if !clip.is_finite() || !eye.is_finite() {
            return Err("Camera matrix and eye must be finite".into());
        }
        self.prepare(&frame, settings)?;
        self.poses.encode(frame.encoder);
        self.shades.encode(frame.encoder);
        self.renderer.draw_projected(frame, clip, eye);
        Ok(())
    }

    fn prepare(&mut self, frame: &Frame<'_>, settings: &App) -> AppResult {
        self.renderer.set_camera_background(settings.background);
        self.renderer.set_view(frame, settings)?;
        self.renderer
            .set_lighting(frame.queue, &settings.lighting, &settings.materials)?;
        self.selector.apply(&mut self.renderer, settings, false);
        Ok(())
    }

    /// Submitted base-LOD triangles before GPU visibility or shadow passes.
    pub fn input_triangles(&self) -> u64 {
        self.renderer.workload().triangles
    }

    pub fn stats(&self) -> DrawStats {
        self.renderer.stats()
    }
    pub fn frame_graph(&self) -> FrameGraph {
        self.renderer.frame_graph()
    }
}
