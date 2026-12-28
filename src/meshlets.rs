//! Static meshlet frustum selection into a single indexed indirect draw.
//! Bind a compatible vertex stream, graphics pipeline and material in the host.
//! Compaction preserves winding, but cluster order can vary across dispatches.
use crate::Mat4;
pub use tide3d_core::meshlet::{Meshlet, Meshlets, frustum_planes};
use wgpu::{self as gpu, BufferUsages as Usage, util::DeviceExt};

const LANES: u32 = 64;
const PLANE_BYTES: u64 = 6 * 16;
const DRAW_BYTES: u64 = 5 * 4;

fn grid(l: &gpu::Limits, clusters: usize, indices: usize) -> Option<(u32, u32)> {
    let cap = l.max_buffer_size.min(l.max_storage_buffer_binding_size);
    let max = l.max_compute_workgroups_per_dimension;
    if clusters == 0
        || indices == 0
        || max == 0
        || clusters as u64 > cap / size_of::<Meshlet>() as u64
        || indices as u64 > cap / 4
        || indices > u32::MAX as usize
        || l.max_uniform_buffer_binding_size < PLANE_BYTES
        || l.max_buffer_size < PLANE_BYTES
        || l.max_bind_groups < 1
        || l.max_bindings_per_bind_group < 5
        || l.max_buffers_and_acceleration_structures_per_shader_stage < 5
        || l.max_storage_buffers_per_shader_stage < 4
        || l.max_uniform_buffers_per_shader_stage < 1
        || l.max_compute_invocations_per_workgroup < LANES
        || l.max_compute_workgroup_size_x < LANES
        || l.max_compute_workgroup_size_y == 0
        || l.max_compute_workgroup_size_z == 0
        || l.max_compute_workgroup_storage_size < 16
    {
        return None;
    }
    let groups = u32::try_from(clusters).ok()?;
    let y = groups.div_ceil(max);
    let x = groups.div_ceil(y);
    (y <= max && x.checked_mul(y).is_some()).then_some((x, y))
}

/// Resident cluster bounds, original and compacted indices and draw arguments.
/// For depth-only rendering, upload [Meshlets::positions] as the vertex buffer.
/// Use one instance per compatible batch. Avoid transparency and draw-order ties.
pub struct GpuMeshlets {
    pipeline: gpu::ComputePipeline,
    group: gpu::BindGroup,
    grid: (u32, u32),
    planes: gpu::Buffer,
    compact: gpu::Buffer,
    draw: gpu::Buffer,
    payload: u64,
}

impl GpuMeshlets {
    /// Returns None on an empty stream, unsupported backend or exceeded device
    /// limits. The original mesh and CPU selection remain available.
    pub fn new(device: &gpu::Device, source: &Meshlets) -> Option<Self> {
        #[cfg(not(target_arch = "wasm32"))]
        match device.adapter_info().backend {
            gpu::Backend::Vulkan | gpu::Backend::Dx12 => {}
            gpu::Backend::Metal if cfg!(target_os = "macos") => {}
            _ => return None,
        }
        let grid = grid(
            &device.limits(),
            source.clusters().len(),
            source.indices().len(),
        )?;
        let upload = |label, contents, usage| {
            device.create_buffer_init(&gpu::util::BufferInitDescriptor {
                label: Some(label),
                contents,
                usage: Usage::STORAGE | usage,
            })
        };
        let create = |label, size, usage| {
            device.create_buffer(&gpu::BufferDescriptor {
                label: Some(label),
                size,
                usage,
                mapped_at_creation: false,
            })
        };
        let planes = create(
            "Meshlet frustum",
            PLANE_BYTES,
            Usage::UNIFORM | Usage::COPY_DST,
        );
        let clusters = upload(
            "Meshlet bounds",
            bytemuck::cast_slice(source.clusters()),
            Usage::empty(),
        );
        let indices = upload(
            "Meshlet source",
            bytemuck::cast_slice(source.indices()),
            Usage::empty(),
        );
        let compact = create(
            "Visible indices",
            indices.size(),
            Usage::STORAGE | Usage::INDEX | Usage::COPY_SRC,
        );
        let draw = upload(
            "Meshlet draw",
            bytemuck::cast_slice(&[0u32, 1, 0, 0, 0]),
            Usage::INDIRECT | Usage::COPY_DST | Usage::COPY_SRC,
        );
        let shader = device.create_shader_module(gpu::include_wgsl!("meshlets.wgsl"));
        let pipeline = device.create_compute_pipeline(&gpu::ComputePipelineDescriptor {
            label: Some("Compact visible meshlets"),
            layout: None,
            module: &shader,
            entry_point: Some("cull"),
            compilation_options: Default::default(),
            cache: None,
        });
        let buffers = [&planes, &clusters, &indices, &compact, &draw];
        let group = device.create_bind_group(&gpu::BindGroupDescriptor {
            label: Some("Meshlet streams"),
            layout: &pipeline.get_bind_group_layout(0),
            entries: &std::array::from_fn::<_, 5, _>(|i| gpu::BindGroupEntry {
                binding: i as u32,
                resource: buffers[i].as_entire_binding(),
            }),
        });
        let payload = PLANE_BYTES + clusters.size() + 2 * indices.size() + DRAW_BYTES;
        Some(Self {
            pipeline,
            group,
            grid,
            planes,
            compact,
            draw,
            payload,
        })
    }

    /// Buffer payload excluding host vertices and driver allocation overhead.
    pub fn buffer_bytes(&self) -> u64 {
        self.payload
    }

    /// Encode one frustum test and index compaction. Submit the encoded work
    /// before changing the clip matrix again on this instance.
    pub fn select(&self, queue: &gpu::Queue, encoder: &mut gpu::CommandEncoder, clip: Mat4) {
        queue.write_buffer(&self.planes, 0, bytemuck::cast_slice(&frustum_planes(clip)));
        // Preserve the constant instance count and the three zero offsets.
        encoder.clear_buffer(&self.draw, 0, Some(4));
        let mut pass = encoder.begin_compute_pass(&gpu::ComputePassDescriptor {
            label: Some("Meshlet culling"),
            timestamp_writes: None,
        });
        pass.set_pipeline(&self.pipeline);
        pass.set_bind_group(0, &self.group, &[]);
        pass.dispatch_workgroups(self.grid.0, self.grid.1, 1);
    }

    /// Use after selection. The host owns pipeline, vertices and submission.
    pub fn draw(&self, pass: &mut gpu::RenderPass<'_>) {
        pass.set_index_buffer(self.compact.slice(..), gpu::IndexFormat::Uint32);
        pass.draw_indexed_indirect(&self.draw, 0);
    }

    /// Size of the COPY_DST buffer needed by [Self::copy_result].
    pub fn readback_bytes(&self) -> u64 {
        DRAW_BYTES + self.compact.size()
    }

    /// Optional diagnostics. Copy the five indexed draw arguments followed by
    /// the full output capacity. Only the first index_count entries are valid.
    pub fn copy_result(&self, encoder: &mut gpu::CommandEncoder, dst: &gpu::Buffer) {
        encoder.copy_buffer_to_buffer(&self.draw, 0, dst, 0, DRAW_BYTES);
        encoder.copy_buffer_to_buffer(&self.compact, 0, dst, DRAW_BYTES, self.compact.size());
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bounded_two_dimensional_dispatch() {
        let mut limits = gpu::Limits {
            max_compute_workgroups_per_dimension: 8,
            ..Default::default()
        };
        assert_eq!(size_of::<Meshlet>(), 32);
        assert_eq!(grid(&limits, 0, 0), None);
        assert_eq!(grid(&limits, 9, 27), Some((5, 2)));
        assert_eq!(grid(&limits, 64, 192), Some((8, 8)));
        assert_eq!(grid(&limits, 65, 195), None);
        limits.max_storage_buffer_binding_size = 96;
        assert_eq!(grid(&limits, 4, 12), None);
        assert_eq!(grid(&limits, 1, 27), None);
        limits.max_storage_buffers_per_shader_stage = 3;
        assert_eq!(grid(&limits, 1, 3), None);
    }
}
