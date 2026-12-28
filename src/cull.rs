//! Stable GPU compaction for orthographic boxes. No per-frame readback.
use crate::Instance;
use wgpu::{self as gpu, BufferUsages as Usage};

const STRIDE: u64 = size_of::<Instance>() as u64;
const LANES: u32 = 64;

pub(super) struct Culler {
    classify: gpu::ComputePipeline,
    offsets: gpu::ComputePipeline,
    scatter: gpu::ComputePipeline,
    layout: gpu::BindGroupLayout,
    batch: Batch,
}

struct Batch {
    bindings: gpu::BindGroup,
    counts: gpu::Buffer,
    visible: gpu::Buffer,
    args: gpu::Buffer,
}

fn supported(limits: &gpu::Limits, bytes: u64) -> bool {
    limits.max_compute_invocations_per_workgroup >= LANES
        && limits.max_compute_workgroup_size_x >= LANES
        && limits.max_compute_workgroup_size_y >= 1
        && limits.max_compute_workgroup_size_z >= 1
        && limits.max_compute_workgroup_storage_size >= 16
        && limits.max_compute_workgroups_per_dimension as u64
            >= (bytes / STRIDE).div_ceil(LANES as u64)
        && limits.max_compute_workgroups_per_dimension >= 2
        && limits.max_bindings_per_bind_group >= 6
        && limits.max_storage_buffers_per_shader_stage >= 4
        && limits.max_uniform_buffers_per_shader_stage >= 2
        && limits.max_buffers_and_acceleration_structures_per_shader_stage >= 6
        && limits.max_storage_buffer_binding_size / 2 >= bytes
        && limits.max_storage_buffer_binding_size >= 32
        && bytes <= limits.max_buffer_size / 2
        && bytes / 2 <= u32::MAX as u64
}

pub(super) fn can_store(device: &gpu::Device, bytes: u64) -> bool {
    // WebGPU, Vulkan and DX12 require compute and indirect execution. Apple1/2
    // lack indirect drawing, so the device-only path leaves iOS on direct draws.
    let backend = if cfg!(target_arch = "wasm32") {
        gpu::Backend::BrowserWebGpu
    } else {
        device.adapter_info().backend
    };
    let indirect = matches!(
        backend,
        gpu::Backend::Vulkan | gpu::Backend::Dx12 | gpu::Backend::BrowserWebGpu
    ) || (backend == gpu::Backend::Metal && cfg!(target_os = "macos"));
    indirect && supported(&device.limits(), bytes)
}

impl Batch {
    fn new(
        device: &gpu::Device,
        layout: &gpu::BindGroupLayout,
        instances: &gpu::Buffer,
        cameras: &gpu::Buffer,
    ) -> Self {
        let make = |label, size, usage| {
            device.create_buffer(&gpu::BufferDescriptor {
                label: Some(label),
                size,
                usage,
                mapped_at_creation: false,
            })
        };
        let counts = make("culling dimensions", 16, Usage::UNIFORM | Usage::COPY_DST);
        let groups = (instances.size() / STRIDE).div_ceil(LANES as u64);
        let masks = make(
            "culling group masks and offsets",
            groups * 32,
            Usage::STORAGE,
        );
        let visible = make(
            "visible boxes",
            2 * instances.size(),
            Usage::STORAGE | Usage::VERTEX,
        );
        let args = make(
            "box draw arguments",
            32,
            Usage::STORAGE | Usage::INDIRECT | Usage::COPY_SRC,
        );
        let resources = [cameras, &counts, instances, &masks, &visible, &args];
        let bindings = device.create_bind_group(&gpu::BindGroupDescriptor {
            label: Some("culling buffers"),
            layout,
            entries: &std::array::from_fn::<_, 6, _>(|i| gpu::BindGroupEntry {
                binding: i as u32,
                resource: resources[i].as_entire_binding(),
            }),
        });
        Self {
            bindings,
            counts,
            visible,
            args,
        }
    }
}

impl Culler {
    pub(super) fn new(
        device: &gpu::Device,
        instances: &gpu::Buffer,
        cameras: &gpu::Buffer,
    ) -> Self {
        let layout = device.create_bind_group_layout(&gpu::BindGroupLayoutDescriptor {
            label: Some("box culling"),
            entries: &std::array::from_fn::<_, 6, _>(|binding| {
                let ty = match binding {
                    0 | 1 => gpu::BufferBindingType::Uniform,
                    _ => gpu::BufferBindingType::Storage {
                        read_only: binding == 2,
                    },
                };
                gpu::BindGroupLayoutEntry {
                    binding: binding as u32,
                    visibility: gpu::ShaderStages::COMPUTE,
                    ty: gpu::BindingType::Buffer {
                        ty,
                        has_dynamic_offset: false,
                        min_binding_size: None,
                    },
                    count: None,
                }
            }),
        });
        let pipelines = device.create_pipeline_layout(&gpu::PipelineLayoutDescriptor {
            label: Some("box culling"),
            bind_group_layouts: &[Some(&layout)],
            ..Default::default()
        });
        let module = device.create_shader_module(gpu::include_wgsl!("cull.wgsl"));
        let pipeline = |entry| {
            device.create_compute_pipeline(&gpu::ComputePipelineDescriptor {
                label: Some(entry),
                layout: Some(&pipelines),
                module: &module,
                entry_point: Some(entry),
                compilation_options: crate::mask_options(entry == "classify"),
                cache: None,
            })
        };
        let batch = Batch::new(device, &layout, instances, cameras);
        Self {
            classify: pipeline("classify"),
            offsets: pipeline("offsets"),
            scatter: pipeline("scatter"),
            layout,
            batch,
        }
    }

    pub(super) fn rebind(
        &mut self,
        device: &gpu::Device,
        instances: &gpu::Buffer,
        cameras: &gpu::Buffer,
    ) {
        self.batch = Batch::new(device, &self.layout, instances, cameras);
    }

    pub(super) fn encode(&self, encoder: &mut gpu::CommandEncoder, queue: &gpu::Queue, count: u32) {
        let groups = count.div_ceil(LANES);
        queue.write_buffer(
            &self.batch.counts,
            0,
            bytemuck::cast_slice(&[
                count,
                groups,
                (self.batch.visible.size() / (2 * STRIDE)) as u32,
                0,
            ]),
        );
        let mut pass = encoder.begin_compute_pass(&gpu::ComputePassDescriptor {
            label: Some("cull boxes"),
            timestamp_writes: None,
        });
        pass.set_bind_group(0, &self.batch.bindings, &[]);
        // Even an empty frame resets the indirect instance count to zero.
        for (pipeline, n) in [
            (&self.classify, groups),
            (&self.offsets, 1),
            (&self.scatter, groups),
        ] {
            if n != 0 {
                pass.set_pipeline(pipeline);
                pass.dispatch_workgroups(n, 2, 1);
            }
        }
    }

    pub(super) fn draw(&self, pass: &mut gpu::RenderPass<'_>, shadow: bool) {
        let half = self.batch.visible.size() / 2;
        let view = u64::from(shadow);
        pass.set_vertex_buffer(0, self.batch.visible.slice(view * half..(view + 1) * half));
        pass.draw_indirect(&self.batch.args, view * 16);
    }

    pub(super) fn copy_count(
        &self,
        encoder: &mut gpu::CommandEncoder,
        dst: &gpu::Buffer,
        shadow: bool,
    ) {
        let view = u64::from(shadow);
        encoder.copy_buffer_to_buffer(&self.batch.args, view * 16 + 4, dst, view * 4, 4);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn capability_and_dispatch_limits() {
        assert_eq!(STRIDE, 68);
        let mut low = gpu::Limits::downlevel_defaults();
        assert!(supported(&low, STRIDE));
        assert!(!supported(
            &gpu::Limits::downlevel_webgl2_defaults(),
            STRIDE
        ));
        low.max_compute_workgroups_per_dimension = 1;
        assert!(!supported(&low, STRIDE));
        low.max_compute_workgroups_per_dimension = 2;
        assert!(supported(&low, 128 * STRIDE));
        assert!(!supported(&low, 129 * STRIDE));
        low.max_storage_buffer_binding_size = 2 * STRIDE - 1;
        assert!(!supported(&low, STRIDE));
    }
}
