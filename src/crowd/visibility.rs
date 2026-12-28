//! Compact placements and clocks together. Draw and dispatch counts stay on
//! the GPU. One workgroup of 64 pose lanes may have unused trailing slots.
use super::{ActorsMut, CrowdBatch, LANES, Usage, gpu};
use crate::{AppResult, NodeId, SceneRenderer};
use gpu::util::DeviceExt;

impl ActorsMut<'_> {
    /// Opt into GPU culling. Supply a local sphere about the actor origin
    /// enclosing all poses, before actor and group transforms. None disables it.
    /// Retains the original drawing order within a group.
    pub fn set_cull_radius(&mut self, radius: Option<f32>) -> AppResult {
        if radius.is_some_and(|r| !r.is_finite() || r <= 0.) {
            return Err("expected a finite positive local actor radius".into());
        }
        self.0.radius = radius;
        Ok(())
    }
}

impl SceneRenderer {
    /// Copy the last indirect draw's actor count (one u32) for diagnostics.
    /// Returns false for a hidden group, a fallback draw or an invalid buffer.
    pub fn copy_crowd_count(
        &self,
        node: NodeId,
        encoder: &mut gpu::CommandEncoder,
        dst: &gpu::Buffer,
    ) -> bool {
        let Some(count) = self.renderer.crowds.commands(node) else {
            return false;
        };
        if dst.size() < 4 || !dst.usage().contains(Usage::COPY_DST) {
            return false;
        }
        encoder.copy_buffer_to_buffer(count, 4, dst, 0, 4);
        true
    }
}

pub(super) struct Visibility {
    stages: [(gpu::ComputePipeline, gpu::BindGroup); 3],
    pub animate: gpu::BindGroup,
    pub placements: gpu::Buffer,
    pub commands: gpu::Buffer,
}

impl Visibility {
    pub fn supported(device: &gpu::Device, batch: &CrowdBatch) -> bool {
        #[cfg(target_arch = "wasm32")]
        let backend = gpu::Backend::BrowserWebGpu;
        #[cfg(not(target_arch = "wasm32"))]
        let backend = device.adapter_info().backend;
        let indirect = matches!(
            backend,
            gpu::Backend::BrowserWebGpu | gpu::Backend::Dx12 | gpu::Backend::Vulkan
        ) || (backend == gpu::Backend::Metal && cfg!(target_os = "macos"));
        indirect
            && device.limits().max_compute_workgroup_storage_size >= 8
            && batch.instances.size() <= device.limits().max_storage_buffer_binding_size
    }

    pub fn new(device: &gpu::Device, batch: &CrowdBatch) -> Self {
        let scratch = |label, size, usage| {
            device.create_buffer(&gpu::BufferDescriptor {
                label: Some(label),
                size,
                usage: Usage::STORAGE | usage,
                mapped_at_creation: false,
            })
        };
        let placements = scratch("Visible actors", batch.instances.size(), Usage::VERTEX);
        let clocks = scratch(
            "Visible clocks",
            batch.animation.playback.size(),
            Usage::empty(),
        );
        let commands = device.create_buffer_init(&gpu::util::BufferInitDescriptor {
            label: Some("Actor draw and dispatch"),
            contents: bytemuck::cast_slice(&[
                (batch.indices.size() / 4) as u32,
                0,
                0,
                0,
                0,
                0,
                1,
                1,
            ]),
            usage: Usage::STORAGE | Usage::INDIRECT | Usage::COPY_SRC | Usage::COPY_DST,
        });
        let blocks = scratch(
            "Actor visibility masks",
            u64::from(batch.animation.stats().actors.div_ceil(LANES)) * 16,
            Usage::empty(),
        );
        let module = device.create_shader_module(gpu::include_wgsl!("../crowd_cull.wgsl"));
        let buffers = [
            &batch.instances,
            &batch.animation.playback,
            &batch.view,
            &placements,
            &clocks,
            &commands,
            &blocks,
        ];
        let stage = |entry: &str, bindings: &[usize]| {
            let pipeline = device.create_compute_pipeline(&gpu::ComputePipelineDescriptor {
                label: Some(entry),
                layout: None,
                module: &module,
                entry_point: Some(entry),
                compilation_options: crate::mask_options(entry == "select_actors"),
                cache: None,
            });
            let group = device.create_bind_group(&gpu::BindGroupDescriptor {
                label: Some(entry),
                layout: &pipeline.get_bind_group_layout(0),
                entries: &bindings
                    .iter()
                    .map(|&i| gpu::BindGroupEntry {
                        binding: i as u32,
                        resource: buffers[i].as_entire_binding(),
                    })
                    .collect::<Vec<_>>(),
            });
            (pipeline, group)
        };
        let stages = [
            stage("select_actors", &[0, 2, 6]),
            stage("offsets", &[5, 6]),
            stage("gather", &[0, 1, 3, 4, 6]),
        ];
        let animate = batch.animation.bind_clocks(device, &clocks);
        Self {
            stages,
            animate,
            placements,
            commands,
        }
    }

    pub fn compact(&self, encoder: &mut gpu::CommandEncoder, count: u32) {
        let mut pass = encoder.begin_compute_pass(&gpu::ComputePassDescriptor {
            label: Some("Cull actors before posing"),
            timestamp_writes: None,
        });
        let groups = count.div_ceil(LANES);
        for ((pipeline, group), n) in self.stages.iter().zip([groups, 1, groups]) {
            pass.set_pipeline(pipeline);
            pass.set_bind_group(0, group, &[]);
            pass.dispatch_workgroups(n, 1, 1);
        }
    }
}
