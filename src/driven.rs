//! Perspective instancing with persistent source buffers. A compute pass chooses
//! visible instance IDs and mesh detail. Submission and any readback stay with
//! the host. Call `upload` for new geometry, `sync` for edited batches and
//! `draw` for each camera frame.
mod capabilities;
pub(crate) use capabilities::indirect;
pub use capabilities::optional_features;
mod clusters;
mod compute;
mod graph;
mod grouped;
mod occlusion;
mod patch;
mod planar;
pub use graph::{FrameGraph, RenderPath, Stage};
#[cfg(feature = "models")]
mod pages;
pub(crate) mod pose;
mod post;
pub(crate) mod shade;
pub use post::PostProcess;
mod raster;
pub(crate) use raster::{CameraOutput, HostView, TransparentBatch};
mod terrain;
mod uploads;
pub(crate) use uploads::Writes;
#[cfg(feature = "diagnostic-timestamps")]
mod timestamps;
#[cfg(feature = "diagnostic-timestamps")]
pub use timestamps::with_color_timestamps;

use crate::{Frame, Geometry, Instance, Mesh, Vec3, mesh::PerspectiveCamera};
use compute::{Compute, Lists};
use raster::Raster;
use std::{
    ops::Range,
    sync::{Arc, OnceLock},
};
use wgpu::{self as gpu, BufferUsages as Usage, util::DeviceExt};

pub(crate) const SAMPLES: u32 = 4;
const STRIDE: u64 = size_of::<Instance>() as u64;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct DrawStats {
    /// Source instances, before culling.
    pub instances: usize,
    /// Nonempty geometry batches.
    pub batches: usize,
    /// Direct or indirect calls encoded, including any empty indirect draws.
    pub draw_calls: usize,
}

/// Renderer-owned source buffers for host draws. Includes inactive batches.
/// Values reflect live wgpu handles, excluding driver pools, frame targets,
/// texture storage, producer and visibility scratch, and in-flight commands.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct BatchResidency {
    pub batches: usize,
    pub active_batches: usize,
    pub geometry_bytes: u64,
    pub instance_bytes: u64,
    /// Explicitly removed batches since the last clear. Replacement uploads
    /// retain a draw handle, so do not count as releases.
    pub released_batches: u64,
    pub released_geometry_bytes: u64,
}

// Recompute only on a batch layout or geometry change. Camera, transform
// and material edits leave the draw budget and storage requirements intact.
#[derive(Clone, Copy, Default)]
pub(crate) struct Workload {
    pub batches: usize,
    pub instances: u64,
    pub triangles: u64,
    pub groupable: bool,
    pub oversized: bool,
    extra_draws: usize,
}

impl Workload {
    pub(crate) fn estimate(
        batches: impl Iterator<Item = (u64, u64, usize, bool)>,
        group_limit: usize,
    ) -> Self {
        let mut budget = Self {
            groupable: true,
            ..Self::default()
        };
        for (instances, faces, levels, storage) in batches {
            if instances == 0 {
                continue;
            }
            budget.batches += 1;
            budget.instances = budget.instances.saturating_add(instances);
            budget.triangles = budget
                .triangles
                .saturating_add(instances.saturating_mul(faces));
            budget.extra_draws += usize::from(levels > 1);
            budget.groupable &= instances == 1 && levels == 1;
            budget.oversized |= !storage;
        }
        budget.groupable &= !budget.oversized && (1..=group_limit).contains(&budget.batches);
        budget
    }
}

struct GeometryBuffers {
    vertices: gpu::Buffer,
    indices: gpu::Buffer,
    count: u32,
}

impl GeometryBuffers {
    fn new(device: &gpu::Device, mesh: &Mesh, writes: &mut Writes) -> Self {
        let mut upload = |usage, contents: &[u8]| {
            writes.record(contents.len());
            device.create_buffer_init(&gpu::util::BufferInitDescriptor {
                label: Some("shared indexed geometry"),
                contents,
                usage,
            })
        };
        Self {
            vertices: upload(Usage::VERTEX, bytemuck::cast_slice(&mesh.vertices)),
            indices: upload(Usage::INDEX, bytemuck::cast_slice(&mesh.indices)),
            count: mesh.indices.len() as u32,
        }
    }

    fn bind(&self, pass: &mut gpu::RenderPass<'_>) {
        pass.set_vertex_buffer(0, self.vertices.slice(..));
        pass.set_index_buffer(self.indices.slice(..), gpu::IndexFormat::Uint32);
    }
}

#[derive(Clone, Copy)]
struct Bounds {
    center: [f32; 3],
    half: [f32; 3],
}

impl Bounds {
    fn from_pair(pair: [&Mesh; 2], max_buffer: u64) -> Result<Self, String> {
        let mut min = Vec3::splat(f32::INFINITY);
        let mut max = -min;
        for mesh in pair {
            if mesh.vertices.is_empty()
                || mesh.indices.is_empty()
                || !mesh.indices.len().is_multiple_of(3)
                || mesh.indices.len() > u32::MAX as usize
                || mesh
                    .indices
                    .iter()
                    .any(|&i| i as usize >= mesh.vertices.len())
                || size_of_val(mesh.indices.as_slice()) as u64 > max_buffer
                || size_of_val(mesh.vertices.as_slice()) as u64 > max_buffer
            {
                return Err("expected an indexed triangle list within device limits".into());
            }
            for v in &mesh.vertices {
                let p = Vec3::from_array(v.position);
                let n = Vec3::from_array(v.normal);
                if !p.is_finite()
                    || !n.is_finite()
                    || n == Vec3::ZERO
                    || !v.uv.iter().all(|x| x.is_finite())
                {
                    return Err("expected finite positions, UVs and nonzero finite normals".into());
                }
                min = min.min(p);
                max = max.max(p);
            }
        }
        Ok(Self {
            center: (min * 0.5 + max * 0.5).to_array(),
            half: (max * 0.5 - min * 0.5).to_array(),
        })
    }
}

struct Allocation {
    source: gpu::Buffer,
    // Created on the first per-batch visibility dispatch. Direct and grouped
    // draws read instance attributes from source and never need ID streams.
    lists: Option<Lists>,
}

impl Allocation {
    fn supports_visibility(&self) -> bool {
        self.source.usage().contains(Usage::STORAGE)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Key {
    Shape(Geometry),
    External(u32),
    #[cfg(feature = "models")]
    Model {
        asset: usize,
        primitive: usize,
    },
}

#[derive(Clone, Copy, PartialEq)]
struct CullView {
    clip: [f32; 16],
    size: (u32, u32),
    lod: f32,
    occlusion: bool,
}

enum SourceUpdate<'a> {
    Diff(&'a [Instance], Option<&'a [usize]>),
    Owned(&'a mut Vec<Instance>),
    Dense(&'a mut Vec<Instance>),
}

impl SourceUpdate<'_> {
    fn records(&self) -> &[Instance] {
        match self {
            Self::Diff(records, _) => records,
            Self::Owned(records) | Self::Dense(records) => records,
        }
    }

    // Publish only after the complete input has passed validation. A producer
    // supplying owned storage can immediately reuse the previous allocation.
    fn publish(self, previous: &mut Vec<Instance>, spans: &[Range<usize>]) {
        match self {
            Self::Owned(input) | Self::Dense(input) => std::mem::swap(input, previous),
            Self::Diff(input, _) => {
                previous.truncate(input.len());
                let shared = previous.len();
                for span in spans {
                    if span.start < shared {
                        let overlap = span.start..span.end.min(shared);
                        previous[overlap.clone()].copy_from_slice(&input[overlap]);
                    }
                }
                previous.extend_from_slice(&input[shared..]);
            }
        }
    }
}

// Non-short-circuit within one matrix so LLVM can validate four lanes
// at once. Still stop at the first invalid record before any GPU writes.
fn finite_transform(record: &Instance) -> bool {
    finite_matrix(&record.matrix)
}

fn finite_matrix(matrix: &[f32; 16]) -> bool {
    matrix.iter().fold(true, |ok, value| ok & value.is_finite())
}

// A compute producer owns every byte of each transform. The renderer
// needs only the draw length and material to consume that stream.
#[derive(Clone, Copy)]
struct Output {
    count: usize,
    slot: u8,
}

pub(super) struct ExternalMeshletSource {
    pub clusters: Vec<crate::meshlets::Meshlet>,
    pub indices: Vec<u32>,
}

const EXTERNAL_MESHLET_MIN_TRIS: usize = 256;

struct Batch {
    visible_for: Option<CullView>,
    key: Key,
    revision: u64,
    texture: raster::BaseMap,
    surface: Option<gpu::BindGroup>,
    transmission: bool,
    glass_faces: i8,
    image: Option<Arc<crate::Texture>>,
    scratch: Vec<usize>,
    meshes: Vec<GeometryBuffers>,
    bounds: Bounds,
    // A planar batch stores compact poses instead of CPU model matrices.
    previous: Vec<Instance>,
    planar: Option<Box<planar::Stream>>,
    output: Option<Output>,
    data: Option<Allocation>,
    meshlet_source: Option<ExternalMeshletSource>,
}

/// Submitted instance bytes and the amount of CPU input considered this frame.
/// A full sync counts all source records. Sparse updates count distinct journal
/// slots, even if multiple writes cancel out before the next render.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct SyncStats {
    /// Instance payload sent to the queue, excluding configuration uniforms.
    pub bytes: usize,
    /// Queue writes for those bytes, including merged spans only once.
    pub writes: usize,
    /// Newly allocated resident instance buffers, excluding visibility scratch.
    pub allocations: usize,
    pub scanned: usize,
    pub sparse: usize,
}
impl SyncStats {
    pub(crate) fn add(&mut self, other: Self) {
        self.bytes += other.bytes;
        self.writes += other.writes;
        self.allocations += other.allocations;
        self.scanned += other.scanned;
        self.sparse += other.sparse;
    }

    fn write(&mut self, queue: &gpu::Queue, buffer: &gpu::Buffer, offset: u64, bytes: &[u8]) {
        queue.write_buffer(buffer, offset, bytes);
        self.writes += 1;
        self.bytes += bytes.len();
    }
}

impl Batch {
    fn geometry_bytes(&self) -> u64 {
        self.meshes
            .iter()
            .map(|mesh| mesh.vertices.size() + mesh.indices.size())
            .sum()
    }

    fn count(&self) -> usize {
        if let Some(output) = self.output {
            return output.count;
        }
        self.planar
            .as_deref()
            .map_or(self.previous.len(), planar::Stream::len)
    }

    fn first(&self) -> Option<&Instance> {
        self.planar
            .as_deref()
            .map(planar::Stream::first)
            .or_else(|| self.previous.first())
    }

    fn material_slot(&self) -> u8 {
        self.output
            .map_or_else(|| self.first().unwrap().color[3], |o| o.slot)
    }

    fn needs_allocation(&self, bytes: u64, storage: bool) -> bool {
        self.data
            .as_ref()
            .is_none_or(|a| a.source.size() < bytes || (!a.supports_visibility() && storage))
    }

    fn allocate(&mut self, device: &gpu::Device, count: usize, storage: bool) {
        let limits = device.limits();
        // Grow incrementally without rounding a supported batch past
        // a binding or dispatch limit. Allocate exactly on first use.
        let capacity = if self.data.is_some() {
            let rounded = (count as u64).next_power_of_two();
            if rounded * STRIDE <= limits.max_buffer_size
                && (!storage || compute::fits(&limits, rounded))
            {
                rounded
            } else {
                count as u64
            }
        } else {
            count as u64
        };
        let mut usage = Usage::VERTEX | Usage::COPY_DST;
        if storage {
            usage |= Usage::STORAGE;
        }
        let source = device.create_buffer(&gpu::BufferDescriptor {
            label: Some("resident instances"),
            size: capacity * STRIDE,
            usage,
            mapped_at_creation: false,
        });
        self.data = Some(Allocation {
            source,
            lists: None,
        });
    }

    fn maps(&self) -> &gpu::BindGroup {
        self.surface.as_ref().unwrap_or(&self.texture.group)
    }

    fn index_counts(&self) -> [u32; 2] {
        [
            self.meshes[0].count,
            self.meshes.get(1).map_or(0, |low| low.count),
        ]
    }

    // Only the scene's revision journal can supply these indices. An expired
    // journal or changed layout always falls through to the full diff.
    fn patch(
        &mut self,
        queue: &gpu::Queue,
        input: &[Instance],
        slots: &[usize],
    ) -> Result<SyncStats, String> {
        let Some(allocation) = &self.data else {
            debug_assert!(input.is_empty());
            return Ok(SyncStats::default());
        };
        let edits = &mut self.scratch;
        edits.clear();
        edits.extend_from_slice(slots);
        edits.sort_unstable();
        edits.dedup();
        let inspected = edits.len();
        // Do not touch the GPU until every changed record has passed validation.
        for &i in edits.iter() {
            if !finite_transform(&input[i]) {
                return Err("non-finite instance transform".into());
            }
        }
        edits.retain(|&i| input[i] != self.previous[i]);
        // Color and palette edits do not affect the visibility list.
        if edits
            .iter()
            .any(|&i| input[i].matrix != self.previous[i].matrix)
        {
            self.visible_for = None;
        }
        let mut stats = SyncStats {
            sparse: inspected,
            ..Default::default()
        };
        for group in edits.chunk_by(|a, b| b - a <= MIN_GAP) {
            let start = group[0];
            let span = start..group[group.len() - 1] + 1;
            let data = &input[span.clone()];
            let payload = bytemuck::cast_slice(data);
            stats.write(queue, &allocation.source, start as u64 * STRIDE, payload);
            self.previous[span].copy_from_slice(data);
        }
        Ok(stats)
    }

    fn sync(
        &mut self,
        device: &gpu::Device,
        queue: &gpu::Queue,
        compute: Option<&Compute>,
        update: SourceUpdate<'_>,
    ) -> Result<SyncStats, String> {
        let dense = matches!(update, SourceUpdate::Dense(_));
        let input = update.records();
        let bytes = size_of_val(input) as u64;
        let limits = device.limits();
        if bytes > limits.max_buffer_size || input.len() > u32::MAX as usize {
            return Err("instance batch exceeds device limits".into());
        }
        if input.is_empty() {
            update.publish(&mut self.previous, &[]);
            return Ok(SyncStats::default());
        }
        let gpu = compute.filter(|_| compute::fits(&limits, input.len() as u64));
        // Shrinking an oversized direct batch may permit GPU mode again.
        let allocate = self.needs_allocation(bytes, gpu.is_some());
        // A simulation already knows its stream changed. Treat that as
        // a single span with no previous records to scan or compare.
        let old = if allocate || dense {
            &[][..]
        } else {
            &self.previous[..]
        };
        let writes = UploadPlan::new(old, input);
        // Validate every span before performing any writes or updating the
        // CPU snapshot. A bad transform in the last span rejects the edit.
        for span in writes.ranges() {
            if !input[span.clone()].iter().all(finite_transform) {
                return Err("non-finite instance transform".into());
            }
        }
        if allocate {
            self.allocate(device, input.len(), gpu.is_some());
        }
        let data = self.data.as_ref().unwrap();
        if input.len() != self.previous.len()
            && let Some(lists) = &data.lists
        {
            lists.configure(queue, self.bounds, input.len() as u32, self.index_counts());
        }
        // Visibility contains indices into the resident source. Color and
        // palette writes leave those indices valid, including on full sync.
        if self.visible_for.is_some()
            && (dense
                || allocate
                || input.len() != self.previous.len()
                || writes.ranges().iter().any(|r| {
                    r.clone()
                        .any(|i| self.previous[i].matrix != input[i].matrix)
                }))
        {
            self.visible_for = None;
        }
        let mut stats = SyncStats {
            scanned: input.len(),
            allocations: usize::from(allocate),
            ..Default::default()
        };
        for span in writes.ranges() {
            let payload = bytemuck::cast_slice(&input[span.clone()]);
            stats.write(queue, &data.source, span.start as u64 * STRIDE, payload);
        }
        update.publish(&mut self.previous, writes.ranges());
        Ok(stats)
    }
}

// Keep queue overhead bounded for scattered edits. Avoid tiny writes when
// uploading a few intervening records would be cheaper than another call.
const MAX_WRITES: usize = 8;
const MIN_GAP: usize = 8;

#[derive(Default)]
pub(crate) struct UploadPlan {
    spans: [Range<usize>; MAX_WRITES],
    len: usize,
}

impl UploadPlan {
    pub(crate) fn new<T: PartialEq>(old: &[T], new: &[T]) -> Self {
        let mut plan = Self::default();
        let start = old.iter().zip(new).take_while(|(a, b)| a == b).count();
        let mut end = new.len();
        while end > start && old.get(end - 1) == Some(&new[end - 1]) {
            end -= 1;
        }
        if start == end {
            return plan;
        }
        // Probe once every MIN_GAP records. Any gap worth skipping includes
        // at least one probe, and a dense update only touches 1/8 of the
        // interior records during planning.
        let limit = end.min(old.len());
        let mut probe = start + MIN_GAP;
        while probe < limit {
            if old[probe] != new[probe] {
                probe += MIN_GAP;
                continue;
            }
            let mut left = probe;
            while left > start && old[left - 1] == new[left - 1] {
                left -= 1;
            }
            while probe < limit && old[probe] == new[probe] {
                probe += 1;
            }
            if probe - left >= MIN_GAP {
                plan.keep_gap(left..probe);
            }
            probe += MIN_GAP;
        }
        plan.finish(start, end)
    }

    fn finish(mut self, mut start: usize, end: usize) -> Self {
        // Reuse the gap slots as write ranges. The last slot is always
        // reserved for the run after the final gap, including appended items.
        self.spans[..self.len].sort_unstable_by_key(|r| r.start);
        for gap in &mut self.spans[..self.len] {
            let next = gap.end;
            *gap = start..gap.start;
            start = next;
        }
        self.spans[self.len] = start..end;
        self.len += 1;
        self
    }

    fn keep_gap(&mut self, gap: Range<usize>) {
        if self.len < MAX_WRITES - 1 {
            self.spans[self.len] = gap;
            self.len += 1;
        } else {
            let shortest = self.spans[..self.len]
                .iter_mut()
                .min_by_key(|s| s.len())
                .unwrap();
            if gap.len() > shortest.len() {
                *shortest = gap;
            }
        }
    }

    pub(crate) fn ranges(&self) -> &[Range<usize>] {
        &self.spans[..self.len]
    }
}

/// Extra mesh draws inside the existing color pass. Called once after opaque
/// draws and once after blended draws. The host supplies matching pipelines
/// for the active target, 4x MSAA and Depth32Float. No attachment is copied.
pub type ColorLayer<'a> = dyn Fn(&mut gpu::RenderPass<'_>, bool) + 'a;

/// One renderer per device and view. Reuse it across frames.
pub struct DrivenRenderer {
    batches: Vec<Batch>,
    next_revision: u64,
    released_batches: u64,
    released_geometry_bytes: u64,
    workload: OnceLock<Workload>,
    group_limit: usize,
    compute: Option<Compute>,
    planar_pipeline: Option<gpu::ComputePipeline>,
    flow_pipeline: Option<gpu::ComputePipeline>,
    raster: Raster,
    pipelines: raster::Pipelines,
    commands: raster::Commands,
    enabled: bool,
    lod_pixels: f32,
    background: u32,
    cache_visibility: bool,
    classified: usize,
    grouped: grouped::Grouped,
    clusters: clusters::Cache,
    terrain: Option<terrain::Surface>,
    post: Option<post::Chain>,
    graph: FrameGraph,
    uploads: uploads::Pending,
    #[cfg(feature = "models")]
    pub(crate) crowds: crate::crowd::scene::SceneBatches,
}

impl DrivenRenderer {
    pub fn new(device: &gpu::Device) -> Self {
        let capable = compute::available(device);
        let masked = capable && capabilities::masked(device);
        let raster = Raster::new(device, capable, masked);
        let compute = capable.then(|| Compute::new(device, &raster));
        Self {
            batches: Vec::new(),
            next_revision: 1,
            released_batches: 0,
            released_geometry_bytes: 0,
            workload: OnceLock::new(),
            group_limit: if capable && !masked {
                grouped::capacity(&device.limits())
            } else {
                0
            },
            compute,
            planar_pipeline: None,
            flow_pipeline: None,
            raster,
            pipelines: raster::Pipelines::new(device),
            commands: raster::Commands::new(),
            enabled: !masked,
            lod_pixels: 28.,
            background: 0x10223b,
            cache_visibility: false,
            classified: 0,
            grouped: grouped::Grouped::default(),
            clusters: clusters::Cache::default(),
            terrain: None,
            post: None,
            graph: FrameGraph::default(),
            uploads: Default::default(),
            #[cfg(feature = "models")]
            crowds: Default::default(),
        }
    }

    /// Reuse indirect commands when the clip transform, viewport, threshold,
    /// source transforms and batch layout all match a submitted frame.
    /// Disable this if a host may discard a recorded frame without submission.
    pub fn set_visibility_cache(&mut self, enabled: bool) {
        self.cache_visibility = enabled;
        self.grouped.visible_for = None;
        for batch in &mut self.batches {
            batch.visible_for = None;
        }
    }

    /// Opt into a shared visibility dispatch when every active batch has one
    /// instance and one mesh, at least 16 batches are active and the table fits.
    /// The default is off. Both paths retain their own visibility caches.
    pub fn set_grouped_culling(&mut self, enabled: bool) {
        self.grouped.enabled = enabled;
    }

    /// Request conservative current-frame occlusion for eligible grouped scenes.
    /// Implies grouped visibility. Falls back to normal culling or direct draws.
    pub fn set_occlusion_culling(&mut self, enabled: bool) {
        self.grouped.occlusion = enabled;
    }

    /// Inspect the stages and extra depth work recorded by the last draw.
    pub fn frame_graph(&self) -> FrameGraph {
        self.graph
    }

    /// Whether the last draw used the shared command buffer, including cache hits.
    pub fn grouped_culling_active(&self) -> bool {
        self.grouped.active
    }

    /// Bytes written to the shared bounds table for the last draw.
    pub fn grouped_upload_bytes(&self) -> usize {
        self.grouped.uploaded
    }

    /// Number of batches classified on the GPU during the last draw.
    pub fn classified_batches(&self) -> usize {
        self.classified
    }

    /// Compare the large-batch parallel scan to its single-workgroup baseline.
    pub fn set_hierarchical_scan(&mut self, enabled: bool) {
        if let Some(compute) = &mut self.compute
            && compute.hierarchical != enabled
        {
            compute.hierarchical = enabled;
            for batch in &mut self.batches {
                batch.visible_for = None;
            }
        }
    }

    /// Publish material and light changes. Returns bytes written to uniforms.
    pub fn set_lighting(
        &mut self,
        queue: &gpu::Queue,
        lights: &crate::Lighting,
        materials: &[crate::StandardMaterial],
    ) -> Result<usize, String> {
        self.raster
            .set_lighting(queue, lights, materials, &mut self.uploads.lighting)
    }

    pub(crate) fn requires_visibility_mask(&self) -> bool {
        self.raster.masked
    }

    /// Toggle GPU visibility and LOD without re-uploading instances.
    pub fn set_gpu_driven(&mut self, enabled: bool) -> bool {
        self.enabled = enabled;
        self.gpu_driven()
    }

    /// If any active batch is too large, use the full-detail direct path
    /// for the whole view. Empty batches are ignored.
    pub fn gpu_driven(&self) -> bool {
        self.enabled && self.compute.is_some() && !self.workload().oversized
    }

    /// Select low detail below this projected size in physical pixels.
    /// Zero retains GPU frustum culling at full geometry detail.
    pub fn set_lod_pixels(&mut self, pixels: f32) {
        if pixels.is_finite() {
            self.lod_pixels = pixels.max(0.);
        }
    }

    /// An opaque 0xRRGGBB sRGB clear color.
    pub fn set_background(&mut self, hex: u32) {
        self.background = hex & 0xffffff;
    }

    // The camera bridge also carries a depth-cleared transparent layer.
    pub(crate) fn set_camera_background(&mut self, color: u32) {
        self.background = if color == 0x0100_0000 {
            color
        } else {
            color & 0x00ff_ffff
        };
    }

    /// Upload both detail meshes. UVs sample the full mesh’s base color map.
    /// The instance supplies the transform and sRGB color. Replacing
    /// a key resets that geometry's instance list. Validation is transactional.
    pub fn upload(
        &mut self,
        device: &gpu::Device,
        queue: &gpu::Queue,
        key: Geometry,
        high: &Mesh,
        low: &Mesh,
    ) -> Result<(), String> {
        self.upload_key(device, queue, Key::Shape(key), high, low)
    }

    #[cfg(feature = "models")]
    pub(crate) fn retain_models(&mut self, keep: impl Fn(usize) -> bool) {
        let before = self.batches.len();
        self.batches.retain(|b| match b.key {
            Key::Shape(_) | Key::External(_) => true,
            Key::Model { asset, .. } => keep(asset),
        });
        if self.batches.len() != before {
            self.commands.clear();
            self.workload.take();
            self.grouped.dirty = true;
        }
    }

    pub(crate) fn has_key(&self, key: Key) -> bool {
        self.batches.iter().any(|b| b.key == key)
    }

    pub(crate) fn external_instances(&self, id: u32) -> Option<&[Instance]> {
        self.batches
            .iter()
            .find(|b| b.key == Key::External(id))
            .filter(|b| b.output.is_none())
            .map(|b| {
                b.planar
                    .as_deref()
                    .map_or(b.previous.as_slice(), planar::Stream::snapshot)
            })
    }

    pub(crate) fn supports_resident_output(device: &gpu::Device, count: usize) -> bool {
        // The storage writer runs independently of indexed indirect support.
        // Direct draws on compute-capable mobile devices can consume it too.
        compute::fits(&device.limits(), count as u64)
    }

    pub(crate) fn resident_output(
        &mut self,
        device: &gpu::Device,
        queue: &gpu::Queue,
        id: u32,
        count: usize,
        slot: u32,
    ) -> Result<gpu::Buffer, String> {
        if !Self::supports_resident_output(device, count) {
            return Err("Expected a non-empty instance output within device compute limits".into());
        }
        if slot >= crate::lighting::MAX_MATERIALS as u32 {
            return Err("Invalid instance output material slot".into());
        }
        let batch = self
            .batches
            .iter_mut()
            .find(|b| b.key == Key::External(id))
            .ok_or("upload this geometry before acquiring its instance output")?;
        let resized = batch.count() != count;
        if batch.needs_allocation(count as u64 * STRIDE, true) {
            batch.allocate(device, count, true);
        }
        let data = batch.data.as_ref().unwrap();
        if resized && let Some(lists) = &data.lists {
            lists.configure(queue, batch.bounds, count as u32, batch.index_counts());
        }
        if resized || batch.output.is_none() {
            self.workload.take();
            self.grouped.dirty = true;
        }
        // Drop pending expansions before they can overwrite the producer.
        // Switching back to CPU input must publish all records from scratch.
        batch.planar = None;
        batch.previous.clear();
        batch.output = Some(Output {
            count,
            slot: slot as u8,
        });
        batch.visible_for = None;
        Ok(data.source.clone())
    }

    pub(crate) fn clear_external(&mut self, device: &gpu::Device) {
        self.commands.clear();
        self.batches = Vec::new();
        self.released_batches = 0;
        self.released_geometry_bytes = 0;
        self.workload.take();
        self.grouped = grouped::Grouped::default();
        self.post = None;
        self.graph = FrameGraph::default();
        self.uploads = Default::default();
        self.raster.clear_view(device);
    }

    pub(crate) fn clear_projector(&mut self, device: &gpu::Device) {
        self.commands.clear();
        self.raster.clear_projector(device);
    }

    /// Cumulative probe work and current residency for this renderer.
    pub fn environment_stats(&self) -> crate::EnvironmentCacheStats {
        self.raster.environment_stats()
    }

    /// Evict one probe revision. Its next use will upload it anew.
    pub fn release_environment(&mut self, device: &gpu::Device, env: &crate::Environment) {
        self.commands.clear();
        self.raster.release_environment(device, env);
    }

    pub(crate) fn clear_environment(&mut self, device: &gpu::Device) {
        self.commands.clear();
        self.raster.clear_environment(device);
    }

    pub(crate) fn external_residency(&self) -> BatchResidency {
        // Query actual source allocations on demand, not an upload estimate.
        // No per-draw accounting, readback or device synchronization.
        let mut totals = BatchResidency {
            released_batches: self.released_batches,
            released_geometry_bytes: self.released_geometry_bytes,
            ..Default::default()
        };
        for batch in &self.batches {
            if matches!(batch.key, Key::External(_)) {
                totals.batches += 1;
                totals.active_batches += usize::from(batch.count() != 0);
                totals.geometry_bytes += batch.geometry_bytes();
                if let Some(allocation) = &batch.data {
                    totals.instance_bytes += allocation.source.size();
                }
            }
        }
        totals
    }

    pub(crate) fn remove_external(&mut self, id: u32) {
        if let Some(i) = self.batches.iter().position(|b| b.key == Key::External(id)) {
            self.commands.clear();
            let batch = self.batches.remove(i);
            self.released_batches += 1;
            self.released_geometry_bytes += batch.geometry_bytes();
            self.workload.take();
            self.grouped.dirty = true;
        }
    }

    pub(crate) fn bind_sampled_base(
        &mut self,
        device: &gpu::Device,
        id: u32,
        base: &gpu::TextureView,
        sampler: &gpu::Sampler,
    ) -> Result<(), String> {
        let batch = self
            .batches
            .iter_mut()
            .find(|b| b.key == Key::External(id))
            .ok_or("Unknown texture batch")?;
        batch.transmission = false;
        batch.glass_faces = 0;
        self.commands.clear();
        batch.surface = Some(
            self.raster
                .map_group(device, base, [None; 9], None, Some(sampler)),
        );
        Ok(())
    }

    pub(crate) fn surface_maps(
        &mut self,
        device: &gpu::Device,
        id: u32,
        maps: [Option<&gpu::TextureView>; 9],
        params: &[f32; 120],
    ) -> Result<(), String> {
        let batch = self
            .batches
            .iter_mut()
            .find(|b| b.key == Key::External(id))
            .ok_or("Unknown surface batch")?;
        batch.transmission = params[94] > 0.;
        batch.glass_faces = if batch.transmission {
            params[57] as i8
        } else {
            0
        };
        self.commands.clear();
        batch.surface = Some(self.raster.map_group(
            device,
            &batch.texture.view,
            maps,
            Some(params),
            batch.texture.sampler.as_ref(),
        ));
        Ok(())
    }

    pub(crate) fn sync_maps(
        &mut self,
        device: &gpu::Device,
        queue: &gpu::Queue,
        maps: &std::collections::BTreeMap<Geometry, Arc<crate::Texture>>,
    ) -> Result<(), String> {
        for batch in &mut self.batches {
            let Key::Shape(key) = batch.key else { continue };
            let map = maps.get(&key);
            match (&batch.image, map) {
                (None, None) => continue,
                (Some(old), Some(new)) if Arc::ptr_eq(old, new) => continue,
                _ => {}
            }
            self.commands.clear();
            batch.texture = self
                .raster
                .texture(device, queue, map.map(Arc::as_ref), true)?;
            batch.image = map.cloned();
        }
        Ok(())
    }

    pub(crate) fn upload_key(
        &mut self,
        device: &gpu::Device,
        queue: &gpu::Queue,
        key: Key,
        high: &Mesh,
        low: &Mesh,
    ) -> Result<(), String> {
        self.upload_key_with_base(device, queue, key, high, low, None)
    }

    #[allow(clippy::too_many_arguments)]
    pub(crate) fn upload_key_with_base(
        &mut self,
        device: &gpu::Device,
        queue: &gpu::Queue,
        key: Key,
        high: &Mesh,
        low: &Mesh,
        base: Option<(gpu::TextureView, gpu::Sampler)>,
    ) -> Result<(), String> {
        let bounds = Bounds::from_pair([high, low], device.limits().max_buffer_size)?;
        let image = high.material.texture.clone();
        let shared = image.as_ref().and_then(|image| {
            self.batches.iter().find(|b| {
                std::mem::discriminant(&b.key) == std::mem::discriminant(&key)
                    && b.image
                        .as_ref()
                        .is_some_and(|other| Arc::ptr_eq(image, other))
            })
        });
        let texture = if let Some((view, sampler)) = base {
            let group = self
                .raster
                .map_group(device, &view, [None; 9], None, Some(&sampler));
            raster::BaseMap {
                view,
                group,
                sampler: Some(sampler),
            }
        } else if let Some(shared) = shared {
            shared.texture.clone()
        } else {
            self.raster
                .texture(device, queue, image.as_deref(), false)?
        };
        let mut meshes = vec![GeometryBuffers::new(
            device,
            high,
            &mut self.uploads.geometry,
        )];
        if !std::ptr::eq(high, low)
            && (high.indices != low.indices || high.vertices != low.vertices)
        {
            meshes.push(GeometryBuffers::new(
                device,
                low,
                &mut self.uploads.geometry,
            ));
        }
        let meshlet_source = if matches!(key, Key::External(_))
            && meshes.len() == 1
            && high.indices.len() >= EXTERNAL_MESHLET_MIN_TRIS * 3
        {
            crate::meshlets::Meshlet::ordered(high)
                .ok()
                .filter(|parts| !parts.is_empty())
                .map(|clusters| ExternalMeshletSource {
                    clusters,
                    indices: high.indices.clone(),
                })
        } else {
            None
        };
        let revision = self.next_revision;
        self.next_revision = self.next_revision.wrapping_add(1);
        let batch = Batch {
            visible_for: None,
            key,
            revision,
            texture,
            surface: None,
            transmission: false,
            glass_faces: 0,
            image,
            scratch: Vec::new(),
            meshes,
            bounds,
            previous: Vec::new(),
            planar: None,
            output: None,
            data: None,
            meshlet_source,
        };
        if let Some(slot) = self.batches.iter_mut().find(|b| b.key == key) {
            self.commands.clear();
            *slot = batch;
        } else {
            self.batches.push(batch);
        }
        self.workload.take();
        self.grouped.dirty = true;
        Ok(())
    }

    /// Set a batch's source instances. Return instance bytes written, excluding
    /// uniforms. At most eight sparse writes are issued per batch. Pass an
    /// empty slice to hide the batch and retain its capacity.
    /// Skip this call entirely on camera-only frames.
    pub fn sync(
        &mut self,
        device: &gpu::Device,
        queue: &gpu::Queue,
        key: Geometry,
        instances: &[Instance],
    ) -> Result<usize, String> {
        self.sync_key(device, queue, Key::Shape(key), instances, None)
            .map(|s| s.bytes)
    }

    pub(crate) fn sync_key(
        &mut self,
        device: &gpu::Device,
        queue: &gpu::Queue,
        key: Key,
        instances: &[Instance],
        changed: Option<&[usize]>,
    ) -> Result<SyncStats, String> {
        self.sync_source(device, queue, key, SourceUpdate::Diff(instances, changed))
    }

    pub(crate) fn sync_owned_external(
        &mut self,
        device: &gpu::Device,
        queue: &gpu::Queue,
        id: u32,
        instances: &mut Vec<Instance>,
    ) -> Result<SyncStats, String> {
        self.sync_source(
            device,
            queue,
            Key::External(id),
            SourceUpdate::Owned(instances),
        )
    }

    pub(crate) fn sync_dense_external(
        &mut self,
        device: &gpu::Device,
        queue: &gpu::Queue,
        id: u32,
        instances: &mut Vec<Instance>,
    ) -> Result<SyncStats, String> {
        self.sync_source(
            device,
            queue,
            Key::External(id),
            SourceUpdate::Dense(instances),
        )
    }

    fn sync_source(
        &mut self,
        device: &gpu::Device,
        queue: &gpu::Queue,
        key: Key,
        update: SourceUpdate<'_>,
    ) -> Result<SyncStats, String> {
        let batch = self
            .batches
            .iter_mut()
            .find(|b| b.key == key)
            .ok_or("upload this geometry before syncing instances")?;
        let instances = update.records();
        let scanned = instances.len();
        let resized = batch.count() != scanned;
        let switching = batch.planar.is_some() || batch.output.is_some();
        // Color and palette edits leave the grouped visibility table intact.
        let regroup = resized
            || (scanned == 1
                && (switching || batch.first().unwrap().matrix != instances[0].matrix));
        let stats = if let SourceUpdate::Diff(records, Some(slots)) = update
            && !resized
            && !switching
        {
            batch.patch(queue, records, slots)?
        } else {
            batch.sync(device, queue, self.compute.as_ref(), update)?
        };
        if resized || batch.output.is_some() {
            self.workload.take();
        }
        if resized || switching {
            batch.output = None;
            batch.visible_for = None;
            batch.planar = None;
        }
        self.grouped.dirty |= regroup;
        self.uploads.instances.add(stats);
        Ok(stats)
    }

    fn active(&self) -> impl Iterator<Item = (&Batch, &Allocation)> {
        Self::active_batches(&self.batches)
    }

    fn active_batches(batches: &[Batch]) -> impl Iterator<Item = (&Batch, &Allocation)> {
        batches
            .iter()
            .filter(|b| b.count() > 0)
            .map(|b| (b, b.data.as_ref().unwrap()))
    }

    fn levels(&self) -> usize {
        if self.gpu_driven() && self.lod_pixels > 0. {
            2
        } else {
            1
        }
    }

    pub(crate) fn indirect_available(&self) -> bool {
        self.compute.is_some() && !self.requires_visibility_mask()
    }

    pub(crate) fn workload(&self) -> Workload {
        *self.workload.get_or_init(|| {
            let mut has_output = false;
            let mut workload = Workload::estimate(
                self.active().map(|(b, a)| {
                    has_output |= b.output.is_some();
                    (
                        b.count() as u64,
                        u64::from(b.meshes[0].count / 3),
                        b.meshes.len(),
                        a.supports_visibility(),
                    )
                }),
                self.group_limit,
            );
            // Even a single compute instance lacks a CPU bounds transform.
            workload.groupable &= !has_output;
            workload
        })
    }

    pub fn stats(&self) -> DrawStats {
        let workload = self.workload();
        DrawStats {
            instances: workload.instances as usize,
            batches: workload.batches,
            draw_calls: workload.batches
                + if self.levels() == 2 {
                    workload.extra_draws
                } else {
                    0
                },
        }
    }

    pub(crate) fn prepare_post(
        &mut self,
        frame: &mut Frame<'_>,
        settings: PostProcess,
    ) -> Result<(), String> {
        post::Chain::prepare(&mut self.post, frame, settings)?;
        if self.post.is_some() {
            frame.format = post::HDR;
        }
        Ok(())
    }

    pub(crate) fn set_projector(
        &mut self,
        device: &gpu::Device,
        view: gpu::TextureView,
    ) -> gpu::TextureView {
        self.commands.clear();
        self.raster.set_projector(device, view)
    }

    pub(crate) fn warm_host(
        &mut self,
        format: gpu::TextureFormat,
        view: &HostView,
        lit: bool,
        materials: usize,
        indirect: bool,
    ) -> (usize, usize) {
        self.pipelines
            .warm(&self.raster, format, view, lit, materials, indirect)
    }

    pub(crate) fn set_host_view(&mut self, host: HostView) {
        self.raster.set_host_view(host);
    }

    pub(crate) fn set_view(&mut self, frame: &Frame<'_>, app: &crate::App) -> Result<(), String> {
        self.raster.set_view(frame, app)
    }

    pub(crate) fn prepare_terrain(
        &mut self,
        frame: &Frame<'_>,
        source: Option<&crate::Terrain>,
    ) -> Result<(), String> {
        let driven = self.gpu_driven() && !self.requires_visibility_mask();
        terrain::Surface::prepare(&mut self.terrain, frame, &mut self.raster, source, driven)
    }
    pub(crate) fn copy_terrain_counts(
        &self,
        encoder: &mut gpu::CommandEncoder,
        dst: &gpu::Buffer,
    ) -> bool {
        self.terrain
            .as_ref()
            .is_some_and(|terrain| terrain.copy(encoder, dst))
    }
    pub(crate) fn prepare_clusters(
        &mut self,
        device: &gpu::Device,
        app: &crate::App,
        geometry: &mut crate::GeometryCache,
    ) {
        let driven = app.meshlets && self.gpu_driven() && !self.requires_visibility_mask();
        if self
            .clusters
            .prepare(device, &self.batches, app, geometry, driven)
        {
            self.grouped.clustered = self.clusters.streams.is_some();
            self.grouped.dirty = true;
            self.grouped.visible_for = None;
        }
    }

    pub(crate) fn copy_meshlet_counts(
        &self,
        encoder: &mut gpu::CommandEncoder,
        dst: &gpu::Buffer,
    ) -> bool {
        let Some(commands) = self.grouped.current() else {
            return false;
        };
        if self.graph.meshlets == 0
            || !dst.usage().contains(Usage::COPY_DST)
            || dst.size() < (self.stats().batches * 4) as u64
        {
            return false;
        }
        commands.copy_indices(encoder, dst, self.stats().batches);
        true
    }

    /// Encode one camera view. Submit this frame before recording another
    /// view with this renderer. No CPU visibility or counter reads occur.
    pub fn draw(&mut self, frame: Frame<'_>, camera: &PerspectiveCamera) {
        let clip = camera.view_projection(frame.size.0.max(1) as f32 / frame.size.1.max(1) as f32);
        self.draw_projected(frame, clip, camera.eye);
    }

    pub(crate) fn draw_projected(&mut self, frame: Frame<'_>, clip: crate::Mat4, eye: Vec3) {
        self.draw_projected_with(frame, clip, eye, None)
    }

    pub(crate) fn draw_projected_with(
        &mut self,
        frame: Frame<'_>,
        clip: crate::Mat4,
        eye: Vec3,
        layer: Option<&ColorLayer<'_>>,
    ) {
        let Frame {
            device,
            queue,
            target,
            format,
            size,
            encoder,
        } = frame;
        self.graph = FrameGraph::default();
        self.classified = 0;
        self.grouped.active = false;
        self.grouped.uploaded = 0;
        if size.0 == 0 || size.1 == 0 {
            self.uploads.publish(&mut self.graph);
            return;
        }
        let driven = self.gpu_driven();
        let levels = self.levels();
        if driven && !self.requires_visibility_mask() {
            let workload = self.workload();
            self.grouped
                .prepare(device, queue, &self.raster, &self.batches, workload);
        }
        // The Hi-Z resolve shader reads all four samples from its input.
        let sample_depth = self.raster.samples() == SAMPLES
            && self.grouped.active
            && self.grouped.occlusion
            && occlusion::supported(&device.limits(), size);
        if sample_depth {
            self.raster.enable_depth_sampling();
        }
        let (view_writes, shadow_writes) =
            self.raster
                .prepare(device, queue, format, size, (clip, eye), self.lod_pixels);
        self.raster.prepare_transparency(device, &self.batches);
        let occlusion = sample_depth
            && self
                .grouped
                .prepare_depth(device, &self.raster, &self.batches, size);
        let view = (driven && self.cache_visibility).then(|| CullView {
            clip: clip.to_cols_array(),
            size,
            lod: self.lod_pixels,
            occlusion,
        });
        let needs_visibility = driven
            && if self.grouped.active {
                view.is_none() || self.grouped.visible_for != view
            } else {
                self.active()
                    .any(|(b, _)| view.is_none() || b.visible_for != view)
            };
        let clustered = self.grouped.active && self.grouped.clustered;
        let path = if clustered {
            if occlusion {
                RenderPath::MeshletsHiZ
            } else {
                RenderPath::Meshlets
            }
        } else if occlusion {
            RenderPath::HiZ
        } else if self.grouped.active {
            RenderPath::Grouped
        } else if driven && self.requires_visibility_mask() {
            RenderPath::Masked
        } else if driven {
            RenderPath::Instanced
        } else {
            RenderPath::Direct
        };
        #[cfg(feature = "models")]
        let animated = self.crowds.active();
        #[cfg(not(feature = "models"))]
        let animated = false;
        self.graph = FrameGraph::compile(
            path,
            needs_visibility,
            (self.planar_pipeline.is_some() || self.flow_pipeline.is_some())
                && self
                    .batches
                    .iter()
                    .any(|b| b.planar.as_deref().is_some_and(planar::Stream::pending)),
            animated,
            self.raster.shadows_active(),
            self.terrain.as_ref().is_some_and(|s| s.stats.indirect),
            self.post
                .as_ref()
                .map_or(post::Mode::Off, post::Chain::mode),
        );
        self.uploads.publish(&mut self.graph);
        self.graph.view_bytes = view_writes.bytes;
        self.graph.view_writes = view_writes.count;
        self.graph.shadow_bytes = shadow_writes.bytes;
        self.graph.shadow_writes = shadow_writes.count;
        self.graph.samples = self.raster.samples();
        self.graph.transmission_allocated = self.raster.transmission_allocated();
        if let Some(surface) = &self.terrain {
            self.graph.terrain = surface.stats;
        }
        if clustered {
            let streams = self.clusters.streams.as_ref().unwrap();
            self.graph.meshlets = streams.count();
            self.graph.meshlet_parents = streams.parent_count;
        }
        for stage in self.graph.stages() {
            match stage {
                Stage::Planar => self.expand_planar(encoder),
                Stage::Depth => self.grouped.depth().depth(
                    encoder,
                    &self.raster,
                    &self.batches,
                    &mut self.graph,
                ),
                Stage::Pyramid => self.grouped.depth().reduce(encoder, &mut self.graph),
                Stage::MeshletVisibility => {
                    self.clusters.streams.as_mut().unwrap().encode(
                        device,
                        encoder,
                        &self.raster,
                        self.grouped.current().unwrap(),
                        occlusion.then(|| self.grouped.depth()),
                    );
                    self.graph.meshlet_dispatches = 3;
                    self.classified = self.workload().batches;
                    self.grouped.visible_for = view;
                }
                Stage::GroupedVisibility => {
                    self.classified = self.grouped.encode(encoder, &self.raster, view, occlusion);
                    self.graph.grouped_dispatches = 1;
                }
                Stage::InstanceVisibility => self.classify(device, queue, encoder, view),
                Stage::Animation => {
                    #[cfg(feature = "models")]
                    self.crowds.sample(queue, encoder, &mut self.graph);
                }
                Stage::Terrain => self.terrain.as_ref().unwrap().encode(encoder, &self.raster),
                Stage::Shadows => self.raster.shadows(
                    &mut self.pipelines,
                    encoder,
                    &self.batches,
                    self.terrain.as_ref(),
                    &mut self.graph,
                ),
                Stage::Color => {
                    self.commands.prepare(
                        device,
                        &self.raster,
                        &mut self.pipelines,
                        &self.batches,
                        &mut self.graph,
                    );
                    self.color(encoder, target, driven, levels, clip, layer);
                }
                Stage::Bloom => {
                    self.post.as_ref().unwrap().bloom(encoder);
                    self.graph.post_draws += 3;
                }
                Stage::ToneMap => {
                    self.post.as_ref().unwrap().display(encoder, target);
                    self.graph.post_draws += 1;
                }
            }
        }
        self.pipelines.report(&mut self.graph);
        if let Some(compute) = &self.compute {
            self.graph.instance_pipeline_count = compute.pipeline_count;
        }
    }

    fn classify(
        &mut self,
        device: &gpu::Device,
        queue: &gpu::Queue,
        encoder: &mut gpu::CommandEncoder,
        view: Option<CullView>,
    ) {
        let compute = self.compute.as_mut().unwrap();
        let mut pass = encoder.begin_compute_pass(&gpu::ComputePassDescriptor {
            label: Some("Tide3D visibility and LOD"),
            timestamp_writes: None,
        });
        pass.set_bind_group(0, &self.raster.view_group, &[]);
        for batch in &mut self.batches {
            if batch.count() == 0 || (view.is_some() && batch.visible_for == view) {
                continue;
            }
            let count = batch.count() as u32;
            let indices = batch.index_counts();
            let data = batch.data.as_mut().unwrap();
            let lists = data.lists.get_or_insert_with(|| {
                let lists = Lists::new(device, compute, &data.source);
                lists.configure(queue, batch.bounds, count, indices);
                self.graph.instance_allocations += 1;
                lists
            });
            compute.encode(
                device,
                &mut pass,
                lists,
                count,
                batch.planar.is_some(),
                &mut self.graph,
            );
            batch.visible_for = view;
            self.classified += 1;
        }
    }

    fn color(
        &mut self,
        encoder: &mut gpu::CommandEncoder,
        target: &gpu::TextureView,
        driven: bool,
        levels: usize,
        clip: crate::Mat4,
        layer: Option<&ColorLayer<'_>>,
    ) {
        let target = self.post.as_ref().map_or(target, |p| &p.scene);
        let grouped = self.grouped.current();
        // Grouped commands always draw zero or one instance, starting at
        // zero. Reuse the direct attribute layout for these indirect calls.
        let indexed_ids = driven && grouped.is_none();
        let draw = |pass: &mut gpu::RenderPass<'_>, i, b: &Batch, a: &Allocation| {
            pass.set_bind_group(2, b.maps(), &[]);
            if indexed_ids {
                let lists = a.lists.as_ref().unwrap();
                pass.set_bind_group(1, &lists.source_group, &[]);
                for (level, mesh) in b.meshes.iter().take(levels).enumerate() {
                    mesh.bind(pass);
                    lists.draw(pass, level as u64, mesh.count, b.count() as u32);
                }
                return;
            }
            pass.set_vertex_buffer(1, a.source.slice(..));
            if let Some(commands) = grouped {
                if let Some(streams) = &self.clusters.streams {
                    pass.set_vertex_buffer(0, b.meshes[0].vertices.slice(..));
                    streams.bind(pass, i);
                } else {
                    b.meshes[0].bind(pass);
                }
                commands.draw(pass, i);
            } else {
                b.meshes[0].bind(pass);
                pass.draw_indexed(0..b.meshes[0].count, 0, 0..b.count() as u32);
            }
        };
        // Reuse the command indices assigned by visibility; only reorder
        // references, never instances within a stream or an InstancedMesh.
        let order = |b: &Batch| {
            self.raster.transparent_order(b.key, || {
                // Native-only batches and older packets lack a source
                // sphere. Project their draw bounds without a GPU readback.
                let center = Vec3::from_array(b.bounds.center).as_dvec3();
                let point = b.first().map_or(center, |instance| {
                    crate::Mat4::from_cols_array(&instance.matrix)
                        .as_dmat4()
                        .transform_point3(center)
                });
                (clip.as_dmat4() * point.extend(1.)).z
            })
        };
        let mut glass = Vec::new();
        let captured_color = self.raster.captures_color();
        if let Some(mut capture) = self.raster.capture(encoder, target, self.background) {
            for (i, (b, a)) in Self::active_batches(&self.batches).enumerate() {
                let state = self.raster.state(b.material_slot());
                if b.transmission {
                    glass.push((order(b), i, b, a, state));
                } else if !state.blended() {
                    capture.set_pipeline(self.pipelines.capture(&self.raster, state, indexed_ids));
                    draw(&mut capture, i, b, a);
                }
            }
        }
        let compare = |a: &[f64; 4], b: &[f64; 4]| {
            // Treat signed zeros equally, falling through to the next key.
            a.iter()
                .zip(b)
                .find(|(x, y)| x != y)
                .map_or(std::cmp::Ordering::Equal, |(x, y)| x.total_cmp(y))
        };
        glass.sort_by(|a, b| compare(&a.0, &b.0));
        self.raster.filter_transmission(encoder, false);
        let color = |pipelines: &mut raster::Pipelines,
                     current: &mut Option<raster::DrawState>,
                     pass: &mut gpu::RenderPass<'_>,
                     i,
                     b: &Batch,
                     a: &Allocation,
                     state| {
            if *current != Some(state) {
                pass.set_pipeline(pipelines.color(&self.raster, state, indexed_ids));
                *current = Some(state);
            }
            draw(pass, i, b, a);
        };
        // Limit full-screen copies and mip generation regardless of scene
        // size. The nearest seven batches receive distinct inputs; all more
        // distant glass shares one background, retaining depth writes.
        const MAX_LAYERS: usize = 8;
        let interleave = self.raster.interleave_transmission();
        let mut blended = Vec::new();
        let mut next_blended = 0;
        let mut start = 0;
        let mut scratch = false;
        for remaining in (0..glass.len().clamp(1, MAX_LAYERS)).rev() {
            let end = glass.len() - remaining;
            let stratum = &glass[start..end];
            let capture_layer = |pipelines: &mut raster::Pipelines,
                                 encoder: &mut gpu::CommandEncoder,
                                 back: bool,
                                 scratch: &mut bool| {
                let mut capture = self.raster.capture_glass(encoder, *scratch);
                for &(_, i, b, a, state) in stratum {
                    let face = if !back {
                        state.front(b.glass_faces)
                    } else if b.glass_faces != 0 {
                        state.face(b.glass_faces, true)
                    } else {
                        continue;
                    };
                    capture.set_pipeline(pipelines.capture(&self.raster, face, indexed_ids));
                    draw(&mut capture, i, b, a);
                }
                drop(capture);
                *scratch = !*scratch;
                self.raster.filter_transmission(encoder, *scratch);
            };
            if stratum.iter().any(|(_, _, b, _, _)| b.glass_faces != 0) {
                capture_layer(&mut self.pipelines, encoder, true, &mut scratch);
            }
            let step = raster::ColorStep {
                first: start == 0,
                last: remaining == 0,
                scratch,
            };
            let mut pass = self.raster.begin(encoder, target, self.background, step);
            let mut current = None;
            if step.first {
                let mut recorded = 0;
                if let Some((bundle, draws)) = self.commands.bundle() {
                    recorded = draws;
                    pass.execute_bundles([bundle]);
                    // Executing a bundle unsets every pass binding. Restore
                    // the shared camera for subsequent transparent/layer draws.
                    pass.set_bind_group(0, self.raster.color_group(scratch), &[]);
                }
                // No second scan when the list covered all active geometry.
                if recorded == 0 || recorded != self.workload().batches {
                    for (i, (b, a)) in Self::active_batches(&self.batches).enumerate() {
                        if b.transmission {
                            continue;
                        }
                        let state = self.raster.state(b.material_slot());
                        if state.blended() {
                            blended.push((order(b), i, b, a, state));
                        } else if !captured_color && recorded == 0 {
                            color(&mut self.pipelines, &mut current, &mut pass, i, b, a, state);
                        }
                    }
                    blended.sort_by(|a, b| compare(&a.0, &b.0));
                }
                if let Some(extra) = layer {
                    extra(&mut pass, false);
                    current = None;
                    pass.set_bind_group(0, self.raster.color_group(scratch), &[]);
                }
            }
            // Merge only the color draws. The refraction source and its
            // eight-layer budget count glass alone. Keep the cursor across
            // passes, even when several panes share the farthest input.
            let mut panes = stratum.iter().peekable();
            loop {
                let entry = if let Some(t) = blended.get(next_blended)
                    && panes
                        .peek()
                        .map_or(step.last, |g| interleave && compare(&t.0, &g.0).is_lt())
                {
                    next_blended += 1;
                    t
                } else if let Some(g) = panes.next() {
                    g
                } else {
                    break;
                };
                let &(_, i, b, a, state) = entry;
                for face in self.raster.color_faces(b, state) {
                    color(&mut self.pipelines, &mut current, &mut pass, i, b, a, face);
                }
            }
            if !step.last {
                // Preserve multisampled coverage and depth, but feed the
                // next layer linear HDR radiance before any display transform.
                drop(pass);
                capture_layer(&mut self.pipelines, encoder, false, &mut scratch);
                start = end;
                continue;
            }
            #[cfg(feature = "models")]
            self.crowds.draw(&mut pass);
            if let Some(tiles) = &self.terrain {
                tiles.draw(&mut pass, &self.raster, &mut self.pipelines);
            }
            if let Some(extra) = layer {
                extra(&mut pass, true);
            }
        }
        self.graph.post_draws += self.raster.finish_origin(encoder, target);
    }

    /// Optional diagnostic copy immediately after a nonzero-sized GPU draw.
    /// Two u32s per active batch in upload order, high detail followed by low.
    /// The host submits the same encoder and maps the destination asynchronously.
    pub fn copy_draw_counts(&self, encoder: &mut gpu::CommandEncoder, dst: &gpu::Buffer) -> bool {
        if !self.gpu_driven()
            || self.graph.path == RenderPath::Direct
            || !dst.usage().contains(Usage::COPY_DST)
            || dst.size() < self.stats().batches as u64 * 8
        {
            return false;
        }
        if let Some(commands) = self.grouped.current() {
            commands.copy_counts(encoder, dst, self.stats().batches);
            return true;
        }
        for (i, (_, a)) in self.active().enumerate() {
            let Some(lists) = &a.lists else { return false };
            lists.copy_counts(encoder, dst, i as u64 * 8);
        }
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Mat4;

    #[test]
    fn instance_validation_covers_every_column_without_checking_packed_color() {
        let mut record = Instance {
            matrix: [f32::MAX; 16],
            color: [255; 4],
        };
        assert!(finite_transform(&record));
        for column in 0..16 {
            for value in [f32::NAN, f32::NEG_INFINITY, f32::INFINITY] {
                record.matrix[column] = value;
                assert!(!finite_transform(&record));
            }
            record.matrix[column] = -f32::MAX;
        }
        assert!(finite_transform(&record));
    }

    #[test]
    fn upload_span_handles_growth_truncation_and_interior_edits() {
        let a = Instance {
            matrix: Mat4::IDENTITY.to_cols_array(),
            color: [255; 4],
        };
        let b = Instance { color: [0; 4], ..a };
        let spans = |old: &[Instance], new: &[Instance]| {
            UploadPlan::new(old, new)
                .ranges()
                .iter()
                .map(|r| (r.start, r.end))
                .collect::<Vec<_>>()
        };
        assert_eq!(spans(&[a, b, a], &[a, a, a]), [(1, 2)]);
        assert!(spans(&[a, b, a], &[a, b]).is_empty());
        assert_eq!(spans(&[a, b, a], &[b, b]), [(0, 1)]);
        assert_eq!(spans(&[a, b], &[a, b, a]), [(2, 3)]);
        assert!(spans(&[a, b], &[]).is_empty());
    }

    #[test]
    fn sparse_plan_keeps_largest_gaps_and_bounds_writes() {
        let a = Instance {
            matrix: Mat4::IDENTITY.to_cols_array(),
            color: [255; 4],
        };
        let b = Instance { color: [0; 4], ..a };
        let old = vec![a; 4096];
        let mut new = old.clone();
        new[0] = b;
        new[4095] = b;
        assert_eq!(UploadPlan::new(&old, &new).ranges(), &[0..1, 4095..4096]);
        for i in (10..3500).step_by(10) {
            new[i] = b;
        }
        let plan = UploadPlan::new(&old, &new);
        assert_eq!(plan.ranges().len(), MAX_WRITES);
        assert_eq!(plan.ranges().last(), Some(&(4095..4096)));
        let mut snapshot = old.clone();
        for span in plan.ranges() {
            snapshot[span.clone()].copy_from_slice(&new[span.clone()]);
        }
        assert_eq!(snapshot, new);
        new.fill(b);
        let dense = UploadPlan::new(&old, &new);
        assert_eq!(dense.ranges().len(), 1);
        assert_eq!(dense.ranges()[0], 0..new.len());
    }

    #[test]
    fn sparse_plan_handles_every_gap_alignment_and_appends() {
        let a = Instance {
            matrix: Mat4::IDENTITY.to_cols_array(),
            color: [255; 4],
        };
        let b = Instance { color: [0; 4], ..a };
        for offset in 1..=MIN_GAP {
            for len in MIN_GAP - 1..=MIN_GAP + 1 {
                let old = vec![a; offset + len];
                let mut new = old.clone();
                new[0] = b;
                new[offset - 1] = b;
                new.push(b);
                let writes = UploadPlan::new(&old, &new);
                assert_eq!(writes.ranges().len(), if len >= MIN_GAP { 2 } else { 1 });
                let mut snapshot = old;
                snapshot.push(a);
                for r in writes.ranges() {
                    snapshot[r.clone()].copy_from_slice(&new[r.clone()]);
                }
                assert_eq!(snapshot, new);
            }
        }
    }

    #[test]
    fn bounds_cover_both_levels_and_validate_before_upload() {
        let high = Geometry::Box.mesh();
        let mut low = Geometry::Plane.mesh();
        for v in &mut low.vertices {
            v.position[0] += 2.;
        }
        let bounds = Bounds::from_pair([&high, &low], u64::MAX).unwrap();
        assert_eq!(bounds.center, [1., 0., 0.]);
        assert_eq!(bounds.half, [1.5, 0.5, 0.5]);
        assert!(Bounds::from_pair([&high, &low], 32).is_err());
        low.indices[0] = u32::MAX;
        assert!(Bounds::from_pair([&high, &low], u64::MAX).is_err());
        low.indices[0] = 0;
        low.vertices[0].position[0] = f32::NAN;
        assert!(Bounds::from_pair([&high, &low], u64::MAX).is_err());
    }
}
