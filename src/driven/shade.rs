//! Straight-line material evaluation. Source geometry, sampler pixels and the
//! writable vertex buffer stay resident. An ordinary update only writes uniforms.
use super::{DrivenRenderer, Key, Usage, gpu};
use gpu::util::DeviceExt;
use std::{
    collections::HashMap,
    mem::size_of_val,
    sync::{Arc, Weak},
};

#[derive(Default)]
pub(crate) struct Shades {
    entries: HashMap<u32, Entry>,
    programs: HashMap<String, Weak<gpu::ComputePipeline>>,
}
struct Entry {
    pipeline: Arc<gpu::ComputePipeline>,
    group: gpu::BindGroup,
    uniforms: gpu::Buffer,
    groups: u32,
    dirty: bool,
}
impl Shades {
    pub(crate) fn remove(&mut self, id: u32) {
        self.entries.remove(&id);
    }
    pub(crate) fn encode(&mut self, encoder: &mut gpu::CommandEncoder) {
        if !self.entries.values().any(|e| e.dirty) {
            return;
        }
        let mut pass = encoder.begin_compute_pass(&gpu::ComputePassDescriptor {
            label: Some("vertex color programs"),
            ..Default::default()
        });
        for e in self.entries.values_mut().filter(|e| e.dirty) {
            pass.set_pipeline(&e.pipeline);
            pass.set_bind_group(0, &e.group, &[]);
            pass.dispatch_workgroups(e.groups, 1, 1);
            e.dirty = false;
        }
    }
}
impl DrivenRenderer {
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn shade(
        &mut self,
        shaders: &mut Shades,
        device: &gpu::Device,
        queue: &gpu::Queue,
        id: u32,
        program: &str,
        rest: &[f32],
        uniforms: &[f32],
        pixels: &[u8],
    ) -> Result<(), String> {
        if uniforms.is_empty() || !uniforms.iter().all(|x| x.is_finite()) {
            return Err("Invalid shader parameters".into());
        }
        if !program.is_empty() {
            let b = self
                .batches
                .iter_mut()
                .find(|b| b.key == Key::External(id))
                .ok_or("Missing shader mesh")?;
            let output_size = b.meshes[0].vertices.size();
            let limits = device.limits();
            let cap = limits
                .max_storage_buffer_binding_size
                .min(limits.max_buffer_size);
            let groups = (output_size / 32).div_ceil(64);
            if program.len() > 65536
                || output_size == 0
                || size_of_val(rest) as u64 != output_size / 32 * 48
                || pixels.is_empty()
                || !pixels.len().is_multiple_of(4)
                || (size_of_val(rest) as u64)
                    .max(pixels.len() as u64)
                    .max(size_of_val(uniforms) as u64)
                    > cap
                || groups > u64::from(limits.max_compute_workgroups_per_dimension)
                || limits.max_compute_invocations_per_workgroup < 64
                || limits.max_compute_workgroup_size_x < 64
                || limits.max_storage_buffers_per_shader_stage < 4
            {
                return Err("Unsupported shader compute layout".into());
            }
            let pipeline = if let Some(p) = shaders.programs.get(program).and_then(Weak::upgrade) {
                p
            } else {
                let module = device.create_shader_module(gpu::ShaderModuleDescriptor {
                    label: Some("host vertex colors"),
                    source: gpu::ShaderSource::Wgsl(program.into()),
                });
                let p = Arc::new(
                    device.create_compute_pipeline(&gpu::ComputePipelineDescriptor {
                        label: Some("host vertex colors"),
                        module: &module,
                        layout: None,
                        entry_point: Some("shade"),
                        compilation_options: Default::default(),
                        cache: None,
                    }),
                );
                shaders.programs.retain(|_, p| p.strong_count() > 0);
                shaders
                    .programs
                    .insert(program.to_owned(), Arc::downgrade(&p));
                p
            };
            let upload = |contents: &[u8]| {
                device.create_buffer_init(&gpu::util::BufferInitDescriptor {
                    label: Some("vertex color input"),
                    usage: Usage::STORAGE,
                    contents,
                })
            };
            let source = upload(bytemuck::cast_slice(rest));
            let image = upload(pixels);
            let palette = device.create_buffer(&gpu::BufferDescriptor {
                label: Some("shader parameters"),
                usage: Usage::STORAGE | Usage::COPY_DST,
                size: size_of_val(uniforms) as u64,
                mapped_at_creation: false,
            });
            let output = device.create_buffer(&gpu::BufferDescriptor {
                label: Some("shaded geometry"),
                usage: Usage::STORAGE | Usage::VERTEX,
                size: output_size,
                mapped_at_creation: false,
            });
            let group = device.create_bind_group(&gpu::BindGroupDescriptor {
                label: Some("retained host colors"),
                layout: &pipeline.get_bind_group_layout(0),
                entries: &std::array::from_fn::<_, 4, _>(|i| gpu::BindGroupEntry {
                    binding: i as u32,
                    resource: [&source, &palette, &image, &output][i].as_entire_binding(),
                }),
            });
            b.meshes[0].vertices = output;
            shaders.entries.insert(
                id,
                Entry {
                    pipeline,
                    group,
                    uniforms: palette,
                    groups: groups as u32,
                    dirty: true,
                },
            );
        }
        let entry = shaders
            .entries
            .get_mut(&id)
            .ok_or("Missing shader attributes")?;
        if entry.uniforms.size() != size_of_val(uniforms) as u64 {
            return Err("Changed shader parameter layout".into());
        }
        queue.write_buffer(&entry.uniforms, 0, bytemuck::cast_slice(uniforms));
        entry.dirty = true;
        Ok(())
    }
}
