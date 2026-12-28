//! Bounded, current-frame opaque depth followed by conservative max reduction.
//! Reuse the color depth attachment, clearing it again before shading.
use super::{Batch, FrameGraph, Raster, gpu};
use crate::{Mat4, Vec3};

pub(super) fn supported(l: &gpu::Limits, size: (u32, u32)) -> bool {
    l.max_sampled_textures_per_shader_stage >= 1
        && l.max_storage_textures_per_shader_stage >= 1
        && l.max_bindings_per_bind_group >= 7
        && l.max_compute_workgroup_size_y >= 8
        && size.0.max(size.1).div_ceil(16) <= l.max_compute_workgroups_per_dimension
}

pub(super) struct HiZ {
    depth: gpu::RenderPipeline,
    resolve: gpu::ComputePipeline,
    reduce: gpu::ComputePipeline,
    pub visibility: gpu::ComputePipeline,
    pub sampled: gpu::BindGroup,
    attachment: gpu::TextureView,
    levels: Vec<Level>,
    // Indices into the full batch vector. Rebuilt only on layout or transform edits.
    casters: Vec<usize>,
}

struct Level {
    bindings: gpu::BindGroup,
    groups: (u32, u32),
}

fn texture(binding: u32, ty: gpu::BindingType) -> gpu::BindGroupLayoutEntry {
    gpu::BindGroupLayoutEntry {
        binding,
        ty,
        visibility: gpu::ShaderStages::COMPUTE,
        count: None,
    }
}

fn sampled(binding: u32, depth: bool) -> gpu::BindGroupLayoutEntry {
    texture(
        binding,
        gpu::BindingType::Texture {
            sample_type: if depth {
                gpu::TextureSampleType::Depth
            } else {
                gpu::TextureSampleType::Float { filterable: false }
            },
            view_dimension: gpu::TextureViewDimension::D2,
            multisampled: depth,
        },
    )
}

fn bind(binding: u32, view: &gpu::TextureView) -> gpu::BindGroupEntry<'_> {
    gpu::BindGroupEntry {
        binding,
        resource: gpu::BindingResource::TextureView(view),
    }
}

impl HiZ {
    pub fn matches(&self, raster: &Raster) -> bool {
        self.attachment == *raster.depth()
    }

    pub fn new(
        device: &gpu::Device,
        raster: &Raster,
        commands: &gpu::BindGroupLayout,
        size: (u32, u32),
    ) -> Self {
        let shader = device.create_shader_module(gpu::ShaderModuleDescriptor {
            label: Some("Conservative max depth"),
            source: gpu::ShaderSource::Wgsl(include_str!("pyramid.wgsl").into()),
        });
        let layout = |entries: &[gpu::BindGroupLayoutEntry]| {
            device.create_bind_group_layout(&gpu::BindGroupLayoutDescriptor {
                label: Some("Hi-Z textures"),
                entries,
            })
        };
        let make = |module: &gpu::ShaderModule,
                    entry: &str,
                    groups: &[Option<&gpu::BindGroupLayout>]| {
            let pipeline_layout = device.create_pipeline_layout(&gpu::PipelineLayoutDescriptor {
                label: Some(entry),
                bind_group_layouts: groups,
                ..Default::default()
            });
            device.create_compute_pipeline(&gpu::ComputePipelineDescriptor {
                label: Some(entry),
                layout: Some(&pipeline_layout),
                module,
                entry_point: Some(entry),
                compilation_options: Default::default(),
                cache: None,
            })
        };
        let output = texture(
            2,
            gpu::BindingType::StorageTexture {
                access: gpu::StorageTextureAccess::WriteOnly,
                format: gpu::TextureFormat::R32Float,
                view_dimension: gpu::TextureViewDimension::D2,
            },
        );
        let first = layout(&[sampled(0, true), output]);
        let next = layout(&[sampled(1, false), output]);
        let read = layout(&[sampled(6, false)]);
        let resolve = make(&shader, "resolve", &[Some(&first)]);
        let reduce = make(&shader, "reduce", &[Some(&next)]);
        let visibility = make(
            &raster.shader,
            "grouped_hiz",
            &[Some(&raster.view_layout), Some(commands), Some(&read)],
        );
        let (mut w, mut h) = (size.0.div_ceil(2), size.1.div_ceil(2));
        let count = w.max(h).ilog2() + 1;
        let chain = device.create_texture(&gpu::TextureDescriptor {
            label: Some("Hi-Z max depths"),
            size: gpu::Extent3d {
                width: w,
                height: h,
                depth_or_array_layers: 1,
            },
            mip_level_count: count,
            sample_count: 1,
            dimension: gpu::TextureDimension::D2,
            format: gpu::TextureFormat::R32Float,
            usage: gpu::TextureUsages::STORAGE_BINDING | gpu::TextureUsages::TEXTURE_BINDING,
            view_formats: &[],
        });
        let sampled = device.create_bind_group(&gpu::BindGroupDescriptor {
            label: Some("Visibility depths"),
            layout: &read,
            entries: &[bind(6, &chain.create_view(&Default::default()))],
        });
        let attachment = raster.depth().clone();
        let mut previous = attachment.clone();
        let mut levels = Vec::with_capacity(count as usize);
        for level in 0..count {
            let dst = chain.create_view(&gpu::TextureViewDescriptor {
                base_mip_level: level,
                mip_level_count: Some(1),
                ..Default::default()
            });
            let bindings = device.create_bind_group(&gpu::BindGroupDescriptor {
                label: Some("Depth reduction step"),
                layout: if level == 0 { &first } else { &next },
                entries: &[bind(u32::from(level != 0), &previous), bind(2, &dst)],
            });
            levels.push(Level {
                bindings,
                groups: (w.div_ceil(8), h.div_ceil(8)),
            });
            previous = dst;
            (w, h) = ((w / 2).max(1), (h / 2).max(1));
        }
        Self {
            depth: raster.pipeline(device, None, false),
            resolve,
            reduce,
            visibility,
            sampled,
            attachment,
            levels,
            casters: vec![],
        }
    }

    // A large, cheap surface makes a useful depth contributor. Bounds only
    // influence selection. Rasterize the real mesh, never the enclosing box.
    pub fn select(&mut self, batches: &[Batch]) {
        let mut candidates = Vec::new();
        for (i, b) in batches.iter().enumerate() {
            let Some(instance) = b.previous.first() else {
                continue;
            };
            let triangles = b.meshes[0].count / 3;
            if triangles > 8192 {
                continue;
            }
            let m = Mat4::from_cols_array(&instance.matrix);
            let e = Vec3::from_array(b.bounds.half);
            let x = m.x_axis.truncate() * e.x;
            let y = m.y_axis.truncate() * e.y;
            let z = m.z_axis.truncate() * e.z;
            let area = x.cross(y).length() + y.cross(z).length() + x.cross(z).length();
            let score = area / (triangles as f32).sqrt();
            if score.is_finite() && score > 0. {
                candidates.push((score, i, triangles));
            }
        }
        candidates.sort_unstable_by(|a, b| b.0.total_cmp(&a.0).then(a.1.cmp(&b.1)));
        self.casters.clear();
        let mut budget = 65_536;
        for (_, i, cost) in candidates {
            if cost <= budget {
                self.casters.push(i);
                budget -= cost;
                if self.casters.len() == 64 {
                    break;
                }
            }
        }
    }

    pub fn has_casters(&self) -> bool {
        !self.casters.is_empty()
    }

    pub fn depth(
        &self,
        encoder: &mut gpu::CommandEncoder,
        raster: &Raster,
        batches: &[Batch],
        graph: &mut FrameGraph,
    ) {
        let mut pass = encoder.begin_render_pass(&gpu::RenderPassDescriptor {
            label: Some("Occluders"),
            depth_stencil_attachment: Some(gpu::RenderPassDepthStencilAttachment {
                view: &self.attachment,
                depth_ops: Some(gpu::Operations {
                    load: gpu::LoadOp::Clear(1.),
                    store: gpu::StoreOp::Store,
                }),
                stencil_ops: None,
            }),
            ..Default::default()
        });
        pass.set_pipeline(&self.depth);
        pass.set_bind_group(0, &raster.view_group, &[]);
        for &i in &self.casters {
            let batch = &batches[i];
            let mesh = &batch.meshes[0];
            mesh.bind(&mut pass);
            pass.set_vertex_buffer(1, batch.data.as_ref().unwrap().source.slice(..));
            pass.draw_indexed(0..mesh.count, 0, 0..1);
            graph.depth_draws += 1;
            graph.depth_triangles += u64::from(mesh.count / 3);
        }
    }

    pub fn reduce(&self, encoder: &mut gpu::CommandEncoder, graph: &mut FrameGraph) {
        let mut pass = encoder.begin_compute_pass(&gpu::ComputePassDescriptor {
            label: Some("Hi-Z reduction"),
            timestamp_writes: None,
        });
        for (i, level) in self.levels.iter().enumerate() {
            if i == 0 {
                pass.set_pipeline(&self.resolve);
            }
            if i == 1 {
                pass.set_pipeline(&self.reduce);
            }
            pass.set_bind_group(0, &level.bindings, &[]);
            pass.dispatch_workgroups(level.groups.0, level.groups.1, 1);
            graph.pyramid_dispatches += 1;
        }
    }
}

#[test]
fn checks_limits_for_odd_attachments() {
    let mut limits = gpu::Limits {
        max_compute_workgroups_per_dimension: 64,
        ..Default::default()
    };
    assert!(supported(&limits, (1024, 1)));
    assert!(!supported(&limits, (1, 1025)));
    limits.max_storage_textures_per_shader_stage = 0;
    assert!(!supported(&limits, (77, 39)));
}
