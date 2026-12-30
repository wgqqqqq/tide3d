//! WebGL-style lower-left 4x MSAA. Mirror the raster origin before coverage,
//! then copy resolved pixels back in display order, without filtering.
//! The driver can still discard tile-local multisample color after resolve.
use super::gpu;

pub(super) struct Flip {
    pub resolved: gpu::TextureView,
    pipeline: gpu::RenderPipeline,
    inputs: gpu::BindGroup,
}

impl Flip {
    pub fn new(device: &gpu::Device, format: gpu::TextureFormat, size: (u32, u32)) -> Self {
        let label = Some("Bottom-origin MSAA display");
        let shader = device.create_shader_module(gpu::ShaderModuleDescriptor {
            label,
            source: gpu::ShaderSource::Wgsl(
                r#"
                @group(0) @binding(0) var image: texture_2d<f32>;
                @vertex fn triangle(@builtin(vertex_index) n: u32) -> @builtin(position) vec4f {
                    let xy = vec2f(f32((n<<1u)&2u), f32(n&2u));
                    return vec4f(xy*2.-vec2f(1.),0.,1.);
                }
                @fragment fn copy_pixel(@builtin(position) p: vec4f) -> @location(0) vec4f {
                    let y = i32(textureDimensions(image).y) - 1 - i32(p.y);
                    return textureLoad(image, vec2i(i32(p.x), y), 0);
                }
                "#
                .into(),
            ),
        });
        let pipeline = device.create_render_pipeline(&gpu::RenderPipelineDescriptor {
            label,
            layout: None,
            vertex: gpu::VertexState {
                module: &shader,
                entry_point: Some("triangle"),
                buffers: &[],
                compilation_options: Default::default(),
            },
            fragment: Some(gpu::FragmentState {
                module: &shader,
                entry_point: Some("copy_pixel"),
                targets: &[Some(gpu::ColorTargetState::from(format))],
                compilation_options: Default::default(),
            }),
            primitive: Default::default(),
            depth_stencil: None,
            multisample: Default::default(),
            multiview_mask: None,
            cache: None,
        });
        let resolved = device
            .create_texture(&gpu::TextureDescriptor {
                label,
                size: gpu::Extent3d {
                    width: size.0,
                    height: size.1,
                    depth_or_array_layers: 1,
                },
                dimension: gpu::TextureDimension::D2,
                sample_count: 1,
                mip_level_count: 1,
                format,
                usage: gpu::TextureUsages::RENDER_ATTACHMENT | gpu::TextureUsages::TEXTURE_BINDING,
                view_formats: &[],
            })
            .create_view(&Default::default());
        let inputs = device.create_bind_group(&gpu::BindGroupDescriptor {
            label,
            layout: &pipeline.get_bind_group_layout(0),
            entries: &[gpu::BindGroupEntry {
                binding: 0,
                resource: gpu::BindingResource::TextureView(&resolved),
            }],
        });
        Self {
            resolved,
            pipeline,
            inputs,
        }
    }

    pub fn present(&self, encoder: &mut gpu::CommandEncoder, target: &gpu::TextureView) {
        let mut pass = encoder.begin_render_pass(&gpu::RenderPassDescriptor {
            label: Some("Bottom-origin MSAA display"),
            color_attachments: &[Some(gpu::RenderPassColorAttachment {
                view: target,
                depth_slice: None,
                resolve_target: None,
                ops: gpu::Operations {
                    load: gpu::LoadOp::Clear(gpu::Color::BLACK),
                    store: gpu::StoreOp::Store,
                },
            })],
            ..Default::default()
        });
        pass.set_pipeline(&self.pipeline);
        pass.set_bind_group(0, &self.inputs, &[]);
        pass.draw(0..3, 0..1);
    }
}
