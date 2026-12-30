//! Resident rest geometry for host-owned skeletons. A pose dispatch changes
//! the vertex stream in place before both shadow and main raster passes.
use super::{Batch, Bounds, DrivenRenderer, Key, Usage, Vec3, gpu};
use crate::Mat4;
use gpu::util::DeviceExt;
use std::{collections::HashMap, mem::size_of_val};

#[derive(Default)]
pub(crate) struct Poses {
    pipeline: Option<gpu::ComputePipeline>,
    skins: HashMap<u32, Skin>,
}

struct Skin {
    base: Bounds,
    palette: gpu::Buffer,
    group: gpu::BindGroup,
    groups: u32,
    dirty: bool,
}

impl Poses {
    pub(crate) fn remove(&mut self, id: u32) {
        self.skins.remove(&id);
    }

    pub(crate) fn encode(&mut self, encoder: &mut gpu::CommandEncoder) {
        if !self.skins.values().any(|s| s.dirty) {
            return;
        }
        let mut pass = encoder.begin_compute_pass(&gpu::ComputePassDescriptor {
            label: Some("host skeletons"),
            ..Default::default()
        });
        pass.set_pipeline(self.pipeline.as_ref().unwrap());
        for s in self.skins.values_mut().filter(|s| s.dirty) {
            pass.set_bind_group(0, &s.group, &[]);
            pass.dispatch_workgroups(s.groups, 1, 1);
            s.dirty = false;
        }
    }

    fn bind(
        &mut self,
        device: &gpu::Device,
        batch: &mut Batch,
        id: u32,
        rest: &[f32],
        matrices: &[[f32; 16]],
    ) -> Result<(), String> {
        let limits = device.limits();
        let size = size_of_val(rest) as u64;
        let bones = size_of_val(matrices) as u64;
        let cap = limits
            .max_storage_buffer_binding_size
            .min(limits.max_buffer_size);
        let groups = (size / 64).div_ceil(64);
        let (rows, extra) = rest.as_chunks::<16>();
        if rows.is_empty()
            || !extra.is_empty()
            || size / 2 != batch.meshes[0].vertices.size()
            || size.max(bones) > cap
            || groups > limits.max_compute_workgroups_per_dimension as u64
            || limits.max_compute_workgroup_size_x < 64
            || limits.max_compute_invocations_per_workgroup < 64
            || limits.max_storage_buffers_per_shader_stage < 3
        {
            return Err("Invalid or oversized GPU skin".into());
        }
        let mut min = Vec3::splat(f32::INFINITY);
        let mut max = -min;
        for row in rows {
            if !row.iter().all(|x| x.is_finite())
                || row[12..].iter().any(|&w| w < 0.)
                || (row[12..].iter().sum::<f32>() - 1.).abs() > 0.00001
                || (0..4).any(|i| {
                    row[12 + i] != 0.
                        && (row[8 + i] < 0.
                            || row[8 + i].fract() != 0.
                            || row[8 + i] as usize >= matrices.len())
                })
            {
                return Err("Invalid joint or non-normalized skin weights".into());
            }
            let p = Vec3::from_slice(row);
            min = min.min(p);
            max = max.max(p);
        }
        let pipeline = self.pipeline.get_or_insert_with(|| {
            let shader = device.create_shader_module(gpu::include_wgsl!("pose.wgsl"));
            device.create_compute_pipeline(&gpu::ComputePipelineDescriptor {
                label: Some("host vertex skinning"),
                module: &shader,
                layout: None,
                entry_point: Some("deform"),
                compilation_options: Default::default(),
                cache: None,
            })
        });
        let source = device.create_buffer_init(&gpu::util::BufferInitDescriptor {
            label: Some("rest pose and weights"),
            usage: Usage::STORAGE,
            contents: bytemuck::cast_slice(rest),
        });
        let palette = device.create_buffer(&gpu::BufferDescriptor {
            label: Some("skeleton palette"),
            usage: Usage::STORAGE | Usage::COPY_DST,
            size: bones,
            mapped_at_creation: false,
        });
        let output = device.create_buffer(&gpu::BufferDescriptor {
            label: Some("deformed geometry"),
            usage: Usage::STORAGE | Usage::VERTEX,
            size: size / 2,
            mapped_at_creation: false,
        });
        let group = device.create_bind_group(&gpu::BindGroupDescriptor {
            label: Some("resident skeleton"),
            layout: &pipeline.get_bind_group_layout(0),
            entries: &std::array::from_fn::<_, 3, _>(|i| gpu::BindGroupEntry {
                binding: i as u32,
                resource: [&source, &palette, &output][i].as_entire_binding(),
            }),
        });
        batch.meshes[0].vertices = output;
        self.skins.insert(
            id,
            Skin {
                base: Bounds {
                    center: (min * 0.5 + max * 0.5).to_array(),
                    half: (max * 0.5 - min * 0.5).to_array(),
                },
                palette,
                group,
                groups: groups as u32,
                dirty: true,
            },
        );
        Ok(())
    }
}

impl DrivenRenderer {
    fn external(&mut self, id: u32) -> Result<&mut Batch, String> {
        self.batches
            .iter_mut()
            .find(|b| b.key == Key::External(id))
            .ok_or_else(|| "Unknown mesh for stream update".into())
    }

    fn invalidate_external(&mut self, id: u32, queue: &gpu::Queue) {
        let b = self.external(id).unwrap();
        if b.count() > 0
            && let Some(lists) = b.data.as_ref().and_then(|d| d.lists.as_ref())
        {
            lists.configure(queue, b.bounds, b.count() as u32, b.index_counts());
        }
        b.visible_for = None;
        self.grouped.dirty = true;
        self.grouped.visible_for = None;
    }

    pub(crate) fn update_indices(
        &mut self,
        device: &gpu::Device,
        queue: &gpu::Queue,
        id: u32,
        indices: &[u32],
    ) -> Result<(), String> {
        let b = self.external(id)?;
        let geom = &mut b.meshes[0];
        let bytes = size_of_val(indices) as u64;
        let count = geom.vertices.size() / 32;
        if indices.is_empty()
            || !indices.len().is_multiple_of(3)
            || indices.len() > u32::MAX as usize
            || bytes > device.limits().max_buffer_size
            || indices.iter().any(|&i| u64::from(i) >= count)
        {
            return Err("Invalid dynamic triangle indices".into());
        }
        if geom.indices.size() < bytes || !geom.indices.usage().contains(Usage::COPY_DST) {
            geom.indices = device.create_buffer(&gpu::BufferDescriptor {
                label: Some("dynamic indices"),
                usage: Usage::INDEX | Usage::COPY_DST,
                size: bytes
                    .next_power_of_two()
                    .min(device.limits().max_buffer_size),
                mapped_at_creation: false,
            });
        }
        queue.write_buffer(&geom.indices, 0, bytemuck::cast_slice(indices));
        geom.count = indices.len() as u32;
        self.uploads.geometry.record(size_of_val(indices));
        self.workload.take();
        self.invalidate_external(id, queue);
        Ok(())
    }

    pub(crate) fn pose(
        &mut self,
        poses: &mut Poses,
        device: &gpu::Device,
        queue: &gpu::Queue,
        id: u32,
        rest: &[f32],
        bones: &[f32],
    ) -> Result<(), String> {
        let (matrices, tail) = bones.as_chunks::<16>();
        if !tail.is_empty() || matrices.is_empty() || !bones.iter().all(|x| x.is_finite()) {
            return Err("Invalid skeleton matrix stream".into());
        }
        let b = self.external(id)?;
        if !rest.is_empty() {
            poses.bind(device, b, id, rest, matrices)?;
        }
        let skin = poses.skins.get_mut(&id).ok_or("Missing rest pose")?;
        if size_of_val(bones) as u64 != skin.palette.size() {
            return Err("Bone count changed without rebinding".into());
        }
        // Nonnegative normalized weights keep every vertex inside the union
        // of transformed boxes, including limbs outside the rest-pose box.
        let center = Vec3::from_array(skin.base.center);
        let [x, y, z] = skin.base.half;
        let mut min = Vec3::splat(f32::INFINITY);
        let mut max = -min;
        for m in matrices {
            let m = Mat4::from_cols_array(m);
            let c = m.transform_point3(center);
            let e = m.x_axis.truncate().abs() * x
                + m.y_axis.truncate().abs() * y
                + m.z_axis.truncate().abs() * z;
            min = min.min(c - e);
            max = max.max(c + e);
        }
        b.bounds = Bounds {
            center: (min * 0.5 + max * 0.5).to_array(),
            half: ((max * 0.5 - min * 0.5) + min.abs().max(max.abs()) * 0.00002).to_array(),
        };
        queue.write_buffer(&skin.palette, 0, bytemuck::cast_slice(bones));
        skin.dirty = true;
        self.invalidate_external(id, queue);
        Ok(())
    }
}
