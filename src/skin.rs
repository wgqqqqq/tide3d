//! Linear blend skinning into the renderer's existing indexed vertex buffers.
use super::{Mat4, Mesh, MeshRenderer, Primitive};
use std::collections::BTreeMap;
use wgpu::{self as gpu, BufferUsages as Usage, util::DeviceExt};

const LANES: u32 = 64;

/// Immutable rest geometry and four normalized influences. UVs come from Mesh.
#[repr(C)]
#[derive(Clone, Copy, Debug, bytemuck::Pod, bytemuck::Zeroable)]
pub struct SkinVertex {
    pub position: [f32; 3],
    pub normal: [f32; 3],
    pub joints: [u16; 4],
    pub weights: [f32; 4],
}

/// Bind one primitive to a palette. Primitives sharing an index reuse one upload.
pub struct SkinBinding {
    pub mesh: usize,
    pub palette: usize,
    pub joint_count: usize,
    pub vertices: Vec<SkinVertex>,
}

pub(super) fn supported(
    limits: &gpu::Limits,
    meshes: &[Mesh],
    bindings: &[SkinBinding],
) -> Result<bool, String> {
    if bindings.is_empty() {
        return Ok(false);
    }
    let mut available = cfg!(target_endian = "little")
        && limits.max_compute_invocations_per_workgroup >= LANES
        && limits.max_compute_workgroup_size_x >= LANES
        && limits.max_compute_workgroup_size_y > 0
        && limits.max_compute_workgroup_size_z > 0
        && limits.max_storage_buffers_per_shader_stage >= 3
        && limits.max_buffers_and_acceleration_structures_per_shader_stage >= 3
        && limits.max_bindings_per_bind_group >= 3;
    let maximum = limits
        .max_buffer_size
        .min(limits.max_storage_buffer_binding_size);
    let mut counts = BTreeMap::new();
    let mut seen = vec![false; meshes.len()];
    for b in bindings {
        let mesh = meshes.get(b.mesh).ok_or("unknown skinned primitive")?;
        if seen[b.mesh] || b.vertices.len() != mesh.vertices.len() {
            return Err("repeated skin binding or mismatched vertex count".into());
        }
        seen[b.mesh] = true;
        if !(1..=65536).contains(&b.joint_count)
            || counts
                .insert(b.palette, b.joint_count)
                .is_some_and(|n| n != b.joint_count)
        {
            return Err("invalid or inconsistent joint count".into());
        }
        for v in &b.vertices {
            if v.joints.iter().any(|&j| j as usize >= b.joint_count)
                || !v.position.into_iter().chain(v.normal).all(f32::is_finite)
                || !v.weights.iter().all(|w| (0.0..=1.0).contains(w))
                || (v.weights.iter().sum::<f32>() - 1.).abs() > 1e-4
            {
                return Err("invalid skin vertex or joint influences".into());
            }
        }
        available &= size_of_val(b.vertices.as_slice()) as u64 <= maximum
            && (b.joint_count * size_of::<Mat4>()) as u64 <= maximum
            && b.vertices.len().div_ceil(LANES as usize)
                <= limits.max_compute_workgroups_per_dimension as usize;
    }
    Ok(available)
}

struct Palette {
    buffer: gpu::Buffer,
    previous: Vec<[f32; 16]>,
    pending: Vec<[f32; 16]>,
}

pub(super) struct Skinning {
    pipeline: gpu::ComputePipeline,
    palettes: BTreeMap<usize, Palette>,
    groups: Vec<(usize, gpu::BindGroup)>,
    uploaded: usize,
}

impl Skinning {
    pub(super) fn new(
        device: &gpu::Device,
        meshes: &[Primitive],
        bindings: &[SkinBinding],
    ) -> Self {
        let pipeline = device.create_compute_pipeline(&gpu::ComputePipelineDescriptor {
            label: Some("linear blend skinning"),
            layout: None,
            module: &device.create_shader_module(gpu::include_wgsl!("skin.wgsl")),
            entry_point: Some("deform"),
            compilation_options: Default::default(),
            cache: None,
        });
        let layout = pipeline.get_bind_group_layout(0);
        let mut palettes = BTreeMap::new();
        let mut groups = Vec::with_capacity(bindings.len());
        for b in bindings {
            let palette = palettes.entry(b.palette).or_insert_with(|| Palette {
                buffer: device.create_buffer(&gpu::BufferDescriptor {
                    label: Some("joint palette"),
                    size: (b.joint_count * size_of::<Mat4>()) as u64,
                    mapped_at_creation: false,
                    usage: Usage::STORAGE | Usage::COPY_DST,
                }),
                previous: Vec::with_capacity(b.joint_count),
                pending: Vec::with_capacity(b.joint_count),
            });
            let rest = device.create_buffer_init(&gpu::util::BufferInitDescriptor {
                label: Some("rest geometry and influences"),
                contents: bytemuck::cast_slice(&b.vertices),
                usage: Usage::STORAGE,
            });
            let buffers = [&rest, &palette.buffer, &meshes[b.mesh].vertices];
            let group = device.create_bind_group(&gpu::BindGroupDescriptor {
                label: Some("skinned primitive"),
                layout: &layout,
                entries: &std::array::from_fn::<_, 3, _>(|i| gpu::BindGroupEntry {
                    binding: i as u32,
                    resource: buffers[i].as_entire_binding(),
                }),
            });
            groups.push((b.mesh, group));
        }
        Self {
            pipeline,
            palettes,
            groups,
            uploaded: 0,
        }
    }
}

impl MeshRenderer {
    pub fn gpu_skinning(&self) -> bool {
        self.skinning.is_some()
    }

    /// Joint bytes written by the last successful GPU pose update. Excludes
    /// camera and object uniforms, unchanged palettes, and initial geometry.
    pub fn palette_bytes(&self) -> usize {
        self.skinning.as_ref().map_or(0, |s| s.uploaded)
    }

    /// Update transforms and materials, then deform the uploaded vertices in
    /// the host's encoder. Geometry, UVs and textures must remain unchanged.
    /// Call draw on the same encoder before submitting and preparing a new pose.
    pub fn update_skinned<'a>(
        &mut self,
        queue: &gpu::Queue,
        encoder: &mut gpu::CommandEncoder,
        meshes: &[Mesh],
        palette: impl Fn(usize) -> Option<&'a [Mat4]>,
    ) -> Result<(), String> {
        let skin = self.skinning.as_mut().ok_or("GPU skinning is inactive")?;
        if meshes.len() != self.meshes.len() {
            return Err("mesh count changed, call upload_skinned".into());
        }
        for (p, mesh) in self.meshes.iter().zip(meshes) {
            // Skip full CPU geometry comparisons on this path.
            super::validate_object_update(&p.previous, mesh)?;
        }
        for (&index, p) in &mut skin.palettes {
            let matrices = palette(index).ok_or("missing joint palette")?;
            if size_of_val(matrices) as u64 != p.buffer.size()
                || !matrices.iter().all(|m| m.is_finite())
            {
                return Err("invalid joint palette".into());
            }
            p.pending.clear();
            p.pending.extend(matrices.iter().map(Mat4::to_cols_array));
        }
        for (p, mesh) in self.meshes.iter_mut().zip(meshes) {
            p.update_object(queue, mesh);
        }
        skin.uploaded = 0;
        for p in skin.palettes.values_mut() {
            if p.pending != p.previous {
                std::mem::swap(&mut p.previous, &mut p.pending);
                let bytes = bytemuck::cast_slice(&p.previous);
                queue.write_buffer(&p.buffer, 0, bytes);
                skin.uploaded += bytes.len();
            }
        }
        let mut pass = encoder.begin_compute_pass(&gpu::ComputePassDescriptor {
            label: Some("skin meshes"),
            timestamp_writes: None,
        });
        pass.set_pipeline(&skin.pipeline);
        for (mesh, group) in &skin.groups {
            let count = self.meshes[*mesh].previous.vertices.len() as u32;
            pass.set_bind_group(0, group, &[]);
            pass.dispatch_workgroups(count.div_ceil(LANES), 1, 1);
        }
        Ok(())
    }

    /// Append a diagnostic copy of a deformed primitive into a host-owned
    /// COPY_DST buffer. The offset must be four-byte aligned.
    pub fn copy_skinned_vertices(
        &self,
        encoder: &mut gpu::CommandEncoder,
        mesh: usize,
        dst: &gpu::Buffer,
        offset: u64,
    ) -> Result<(), String> {
        let skin = self.skinning.as_ref().ok_or("GPU skinning is inactive")?;
        if !skin.groups.iter().any(|(i, _)| *i == mesh) {
            return Err("mesh is not skinned".into());
        }
        let src = &self.meshes[mesh].vertices;
        if !dst.usage().contains(Usage::COPY_DST)
            || !offset.is_multiple_of(gpu::COPY_BUFFER_ALIGNMENT)
            || dst.size().saturating_sub(offset) < src.size()
        {
            return Err("invalid skinned readback destination".into());
        }
        encoder.copy_buffer_to_buffer(src, 0, dst, offset, src.size());
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn packed_layout_limits_and_indices() {
        assert_eq!(size_of::<SkinVertex>(), 48);
        assert_eq!(size_of::<crate::Vertex>(), 32);
        let mesh = super::super::tests::triangle();
        let vertices = mesh
            .vertices
            .iter()
            .map(|v| SkinVertex {
                position: v.position,
                normal: v.normal,
                joints: [0; 4],
                weights: [1., 0., 0., 0.],
            })
            .collect();
        let mut bindings = [SkinBinding {
            mesh: 0,
            palette: 0,
            joint_count: 1,
            vertices,
        }];
        let meshes = [mesh];
        let mut limits = gpu::Limits::downlevel_defaults();
        assert!(supported(&limits, &meshes, &bindings).unwrap());
        assert!(
            !supported(
                &gpu::Limits::downlevel_webgl2_defaults(),
                &meshes,
                &bindings
            )
            .unwrap()
        );
        limits.max_storage_buffer_binding_size = 143;
        assert!(!supported(&limits, &meshes, &bindings).unwrap());
        bindings[0].vertices[1].joints[0] = 1;
        assert!(supported(&limits, &meshes, &bindings).is_err());
    }
}
