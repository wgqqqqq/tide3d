//! Generate filtered linear levels without ever sampling the writable subresource.
use super::{Format, gpu};

pub(super) struct Pyramid {
    pub sampled: gpu::TextureView,
    pipeline: gpu::RenderPipeline,
    levels: Vec<(gpu::TextureView, gpu::BindGroup)>,
}

impl Pyramid {
    pub fn new(
        device: &gpu::Device,
        texture: &gpu::Texture,
        format: Format,
        sampler: &gpu::Sampler,
    ) -> Self {
        let shader = device.create_shader_module(gpu::ShaderModuleDescriptor {
            label: Some("HDR downsample"),
            source: gpu::ShaderSource::Wgsl(
                r#"
                @group(0) @binding(0) var src: texture_2d<f32>;
                @group(0) @binding(1) var filt: sampler;
                @vertex fn vs(@builtin(vertex_index) i:u32) -> @builtin(position) vec4f {
                    return vec4f(vec2f(f32(i & 1u),f32(i >> 1u))*4.-1.,0.,1.);
                }
                @fragment fn fs(@builtin(position) p:vec4f) -> @location(0) vec4f {
                    let size=max(textureDimensions(src)/2u,vec2u(1u));
                    return textureSampleLevel(src,filt,p.xy/vec2f(size),0.);
                }
            "#
                .into(),
            ),
        });
        let pipeline = device.create_render_pipeline(&gpu::RenderPipelineDescriptor {
            label: Some("render target mips"),
            layout: None,
            vertex: gpu::VertexState {
                module: &shader,
                entry_point: Some("vs"),
                compilation_options: Default::default(),
                buffers: &[],
            },
            fragment: Some(gpu::FragmentState {
                module: &shader,
                entry_point: Some("fs"),
                compilation_options: Default::default(),
                targets: &[Some(format.into())],
            }),
            primitive: Default::default(),
            depth_stencil: None,
            multisample: Default::default(),
            multiview_mask: None,
            cache: None,
        });
        let layout = pipeline.get_bind_group_layout(0);
        let view = |level| {
            texture.create_view(&gpu::TextureViewDescriptor {
                base_mip_level: level,
                mip_level_count: Some(1),
                ..Default::default()
            })
        };
        let levels = (1..texture.mip_level_count())
            .map(|level| {
                let group = device.create_bind_group(&gpu::BindGroupDescriptor {
                    label: Some("downsample source"),
                    layout: &layout,
                    entries: &[
                        gpu::BindGroupEntry {
                            binding: 0,
                            resource: gpu::BindingResource::TextureView(&view(level - 1)),
                        },
                        gpu::BindGroupEntry {
                            binding: 1,
                            resource: gpu::BindingResource::Sampler(sampler),
                        },
                    ],
                });
                (view(level), group)
            })
            .collect();
        Self {
            sampled: texture.create_view(&Default::default()),
            pipeline,
            levels,
        }
    }

    pub fn encode(&self, encoder: &mut gpu::CommandEncoder) {
        for (view, group) in &self.levels {
            let mut pass = encoder.begin_render_pass(&gpu::RenderPassDescriptor {
                color_attachments: &[Some(gpu::RenderPassColorAttachment {
                    view,
                    depth_slice: None,
                    resolve_target: None,
                    ops: gpu::Operations {
                        load: gpu::LoadOp::Clear(gpu::Color::TRANSPARENT),
                        store: gpu::StoreOp::Store,
                    },
                })],
                ..Default::default()
            });
            pass.set_pipeline(&self.pipeline);
            pass.set_bind_group(0, group, &[]);
            pass.draw(0..3, 0..1);
        }
    }
}
