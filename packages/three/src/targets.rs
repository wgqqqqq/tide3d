//! ShaderMaterial passes keep attachments on the same WebGPU device as the
//! ordinary scene renderer. Texture handles, never pixel readbacks, connect passes.
use std::collections::HashMap;
use tide3d::{
    Frame,
    wgpu::{self as gpu, util::DeviceExt},
};

type Format = gpu::TextureFormat;
type Result<T> = std::result::Result<T, String>;

struct Program {
    pipeline: gpu::RenderPipeline,
    layout: gpu::BindGroupLayout,
    textures: usize,
    format: Format,
    depth: bool,
    stride: u64,
}
struct Image {
    view: gpu::TextureView,
    sampler: gpu::Sampler,
    depth: Option<gpu::TextureView>,
    format: Format,
    size: (u32, u32),
    target: bool,
}

#[derive(Default)]
pub struct Targets {
    programs: HashMap<u32, Program>,
    images: HashMap<u32, Image>,
    buffers: HashMap<u32, gpu::Buffer>,
}

pub fn glsl(source: &str, stage: naga::ShaderStage) -> Result<String> {
    if source.len() > 65536 {
        return Err("GLSL shader too large".into());
    }
    let module = naga::front::glsl::Frontend::default()
        .parse(&stage.into(), source)
        .map_err(|e| e.emit_to_string(source))?;
    let info = naga::valid::Validator::new(
        naga::valid::ValidationFlags::all(),
        naga::valid::Capabilities::empty(),
    )
    .validate(&module)
    .map_err(|e| e.emit_to_string(source))?;
    naga::back::wgsl::write_string(&module, &info, naga::back::wgsl::WriterFlags::empty())
        .map_err(|e| e.to_string())
}

impl Targets {
    /// Native hosts aggregate all submitted passes into a single frame report.
    #[cfg(feature = "live-targets")]
    pub fn count(&self, mut commands: &[u32]) -> Result<(usize, usize)> {
        let (mut draws, mut instances) = (0, 0usize);
        while let Some(key) = commands.first() {
            let p = self.programs.get(key).ok_or("Missing shader")?;
            let (row, rest) = commands
                .split_at_checked(9 + p.textures)
                .ok_or("Truncated draw")?;
            draws += 1;
            instances = instances
                .checked_add(row[6] as usize)
                .ok_or("Too many instances")?;
            commands = rest;
        }
        Ok((draws, instances))
    }
    #[cfg(any(target_arch = "wasm32", feature = "live-targets"))]
    pub fn release(&mut self, id: u32) {
        self.images.remove(&id);
        self.buffers.remove(&id);
        self.programs.remove(&id);
    }
    pub fn buffer(&mut self, device: &gpu::Device, id: u32, bytes: &[u8]) -> Result<()> {
        if bytes.is_empty()
            || bytes.len() as u64 > device.limits().max_buffer_size
            || !bytes.len().is_multiple_of(4)
        {
            return Err("Invalid attribute buffer".into());
        }
        let buffer = device.create_buffer_init(&gpu::util::BufferInitDescriptor {
            label: Some("three attribute"),
            contents: bytes,
            usage: gpu::BufferUsages::VERTEX | gpu::BufferUsages::INDEX,
        });
        self.buffers.insert(id, buffer);
        Ok(())
    }
    pub fn image(
        &mut self,
        device: &gpu::Device,
        queue: &gpu::Queue,
        [id, w, h, flags]: [u32; 4],
        data: &[u8],
    ) -> Result<()> {
        if w == 0 || h == 0 || w.max(h) > device.limits().max_texture_dimension_2d {
            return Err("Invalid texture dimensions".into());
        }
        let target = flags & 1 != 0;
        let format = if flags & 2 != 0 {
            Format::Rgba16Float
        } else if flags & 32 != 0 {
            Format::Rgba8UnormSrgb
        } else {
            Format::Rgba8Unorm
        };
        let size = gpu::Extent3d {
            width: w,
            height: h,
            depth_or_array_layers: 1,
        };
        let make = |format, usage| {
            device.create_texture(&gpu::TextureDescriptor {
                label: Some("three texture"),
                size,
                mip_level_count: 1,
                sample_count: 1,
                dimension: gpu::TextureDimension::D2,
                format,
                usage,
                view_formats: &[],
            })
        };
        let attachment = gpu::TextureUsages::RENDER_ATTACHMENT;
        let texture = make(
            format,
            gpu::TextureUsages::TEXTURE_BINDING
                | if target {
                    attachment
                } else {
                    gpu::TextureUsages::COPY_DST
                },
        );
        if !target {
            if data.len() != w as usize * h as usize * 4 || flags & 2 != 0 {
                return Err("Expected RGBA8 texture".into());
            }
            queue.write_texture(
                texture.as_image_copy(),
                data,
                gpu::TexelCopyBufferLayout {
                    offset: 0,
                    bytes_per_row: Some(w * 4),
                    rows_per_image: None,
                },
                size,
            );
        }
        let depth = (flags & 4 != 0)
            .then(|| make(Format::Depth32Float, attachment).create_view(&Default::default()));
        let mode = if flags & 8 != 0 {
            gpu::FilterMode::Nearest
        } else {
            gpu::FilterMode::Linear
        };
        let wrap = if flags & 16 != 0 {
            gpu::AddressMode::Repeat
        } else {
            gpu::AddressMode::ClampToEdge
        };
        let sampler = device.create_sampler(&gpu::SamplerDescriptor {
            mag_filter: mode,
            min_filter: mode,
            address_mode_u: wrap,
            address_mode_v: wrap,
            ..Default::default()
        });
        self.images.insert(
            id,
            Image {
                view: texture.create_view(&Default::default()),
                sampler,
                depth,
                format,
                size: (w, h),
                target,
            },
        );
        Ok(())
    }
    pub fn program(
        &mut self,
        device: &gpu::Device,
        canvas: Format,
        vs: &str,
        fs: &str,
        params: &[u32],
    ) -> Result<()> {
        let &[id, target, flags, count, ref widths @ ..] = params else {
            return Err("Missing program header".into());
        };
        if count > 8 || widths.len() > 8 || widths.is_empty() {
            return Err("Shader attribute or texture count unsupported".into());
        }
        let format = if target == 0 {
            canvas
        } else {
            self.images.get(&target).ok_or("Missing attachment")?.format
        };
        let shader = |src, kind| -> Result<_> {
            let code = glsl(src, kind)?;
            Ok(device.create_shader_module(gpu::ShaderModuleDescriptor {
                label: Some("ShaderMaterial"),
                source: gpu::ShaderSource::Wgsl(code.into()),
            }))
        };
        let vertex = shader(vs, naga::ShaderStage::Vertex)?;
        let fragment = shader(fs, naga::ShaderStage::Fragment)?;
        let entry = |binding, ty| gpu::BindGroupLayoutEntry {
            binding,
            visibility: gpu::ShaderStages::VERTEX_FRAGMENT,
            ty,
            count: None,
        };
        let mut entries = vec![entry(
            0,
            gpu::BindingType::Buffer {
                ty: gpu::BufferBindingType::Uniform,
                has_dynamic_offset: false,
                min_binding_size: None,
            },
        )];
        for i in 0..count {
            entries.push(entry(
                i * 2 + 1,
                gpu::BindingType::Texture {
                    sample_type: gpu::TextureSampleType::Float { filterable: true },
                    view_dimension: gpu::TextureViewDimension::D2,
                    multisampled: false,
                },
            ));
            entries.push(entry(
                i * 2 + 2,
                gpu::BindingType::Sampler(gpu::SamplerBindingType::Filtering),
            ));
        }
        let layout = device.create_bind_group_layout(&gpu::BindGroupLayoutDescriptor {
            label: None,
            entries: &entries,
        });
        let pipe_layout = device.create_pipeline_layout(&gpu::PipelineLayoutDescriptor {
            label: None,
            bind_group_layouts: &[Some(&layout)],
            ..Default::default()
        });
        let mut attributes = Vec::new();
        let mut stride = 0;
        for (location, &width) in widths.iter().enumerate() {
            use gpu::VertexFormat::*;
            let format = match width {
                1 => Float32,
                2 => Float32x2,
                3 => Float32x3,
                4 => Float32x4,
                _ => return Err("Invalid attribute width".into()),
            };
            attributes.push(gpu::VertexAttribute {
                offset: stride,
                format,
                shader_location: location as u32,
            });
            stride += format.size();
        }
        let instance =
            gpu::vertex_attr_array![8=>Float32x4,9=>Float32x4,10=>Float32x4,11=>Float32x4];
        let buffers = [
            Some(gpu::VertexBufferLayout {
                array_stride: stride,
                step_mode: gpu::VertexStepMode::Vertex,
                attributes: &attributes,
            }),
            Some(gpu::VertexBufferLayout {
                array_stride: 64,
                step_mode: gpu::VertexStepMode::Instance,
                attributes: &instance,
            }),
        ];
        let depth = flags & 4 != 0;
        let pipeline = device.create_render_pipeline(&gpu::RenderPipelineDescriptor {
            label: Some("three target pass"),
            layout: Some(&pipe_layout),
            vertex: gpu::VertexState {
                module: &vertex,
                entry_point: None,
                compilation_options: Default::default(),
                buffers: &buffers,
            },
            primitive: gpu::PrimitiveState {
                cull_mode: match flags & 3 {
                    0 => Some(gpu::Face::Back),
                    1 => Some(gpu::Face::Front),
                    _ => None,
                },
                ..Default::default()
            },
            depth_stencil: depth.then(|| gpu::DepthStencilState {
                format: Format::Depth32Float,
                depth_write_enabled: Some(flags & 8 != 0),
                depth_compare: Some(if flags & 16 != 0 {
                    gpu::CompareFunction::LessEqual
                } else {
                    gpu::CompareFunction::Always
                }),
                stencil: Default::default(),
                bias: Default::default(),
            }),
            multisample: Default::default(),
            fragment: Some(gpu::FragmentState {
                module: &fragment,
                entry_point: None,
                compilation_options: Default::default(),
                targets: &[Some(gpu::ColorTargetState {
                    format,
                    blend: (flags & 32 != 0).then_some(gpu::BlendState::ALPHA_BLENDING),
                    write_mask: gpu::ColorWrites::ALL,
                })],
            }),
            multiview_mask: None,
            cache: None,
        });
        self.programs.insert(
            id,
            Program {
                pipeline,
                layout,
                textures: count as usize,
                format,
                depth,
                stride,
            },
        );
        Ok(())
    }

    #[cfg(target_arch = "wasm32")]
    pub fn offscreen(
        &self,
        device: &gpu::Device,
        queue: &gpu::Queue,
        id: u32,
        commands: &[u32],
        data: &[f32],
    ) -> Result<()> {
        let mut encoder = device.create_command_encoder(&Default::default());
        self.encode_offscreen(device, queue, &mut encoder, id, commands, data)?;
        queue.submit([encoder.finish()]);
        Ok(())
    }

    /// A lit camera pass uses the resident scene renderer and the same texture
    /// registry as full-screen shaders. Submit before the next camera changes
    /// the bridge's shared lighting, visibility and instance buffers.
    #[cfg(any(target_arch = "wasm32", feature = "live-targets"))]
    pub fn scene(
        &self,
        bridge: &mut super::Bridge,
        id: u32,
        view: &[f32],
        palette: &[f32],
    ) -> Result<()> {
        let image = self
            .images
            .get(&id)
            .filter(|i| i.target)
            .ok_or("Missing scene target")?;
        let device = bridge.device.clone();
        let queue = bridge.queue.clone();
        let mut encoder = device.create_command_encoder(&Default::default());
        bridge.draw(
            Frame {
                device: &device,
                queue: &queue,
                target: &image.view,
                format: image.format,
                size: image.size,
                encoder: &mut encoder,
            },
            view,
            palette,
        )?;
        queue.submit([encoder.finish()]);
        Ok(())
    }

    /// Record into the host encoder. Each pass owns its uniform snapshot.
    /// The native host can stage and submit a whole pass chain at once.
    pub fn encode_offscreen(
        &self,
        device: &gpu::Device,
        queue: &gpu::Queue,
        encoder: &mut gpu::CommandEncoder,
        id: u32,
        commands: &[u32],
        data: &[f32],
    ) -> Result<()> {
        let image = self
            .images
            .get(&id)
            .filter(|i| i.target)
            .ok_or("Missing render target")?;
        self.draw(
            Frame {
                device,
                queue,
                target: &image.view,
                format: image.format,
                size: image.size,
                encoder,
            },
            id,
            commands,
            data,
        )
    }

    pub fn draw(
        &self,
        frame: Frame<'_>,
        id: u32,
        mut commands: &[u32],
        data: &[f32],
    ) -> Result<()> {
        let depth = self.images.get(&id).and_then(|i| i.depth.as_ref());
        let clear = data
            .first_chunk::<4>()
            .ok_or("Missing clear color")?
            .map(f64::from);
        let uniform = frame
            .device
            .create_buffer_init(&gpu::util::BufferInitDescriptor {
                label: Some("three pass uniforms"),
                contents: bytemuck::cast_slice(data),
                usage: gpu::BufferUsages::UNIFORM,
            });
        let mut pass = frame.encoder.begin_render_pass(&gpu::RenderPassDescriptor {
            color_attachments: &[Some(gpu::RenderPassColorAttachment {
                view: frame.target,
                resolve_target: None,
                depth_slice: None,
                ops: gpu::Operations {
                    load: gpu::LoadOp::Clear(gpu::Color {
                        r: clear[0],
                        g: clear[1],
                        b: clear[2],
                        a: clear[3],
                    }),
                    store: gpu::StoreOp::Store,
                },
            })],
            depth_stencil_attachment: depth.map(|view| gpu::RenderPassDepthStencilAttachment {
                view,
                depth_ops: Some(gpu::Operations {
                    load: gpu::LoadOp::Clear(1.),
                    store: gpu::StoreOp::Discard,
                }),
                stencil_ops: None,
            }),
            ..Default::default()
        });
        while !commands.is_empty() {
            let &[
                program,
                vertex,
                index,
                instance,
                start,
                count,
                n,
                offset,
                size,
                ref rest @ ..,
            ] = commands
            else {
                return Err("Truncated draw".into());
            };
            let p = self.programs.get(&program).ok_or("Missing shader")?;
            if p.format != frame.format
                || p.depth != depth.is_some()
                || rest.len() < p.textures
                || !(offset as usize).is_multiple_of(64)
                || size == 0
                || size > 16384
                || u64::from(offset) + u64::from(size) > data.len() as u64
            {
                return Err("Invalid draw state".into());
            }
            let mut entries = vec![gpu::BindGroupEntry {
                binding: 0,
                resource: gpu::BindingResource::Buffer(gpu::BufferBinding {
                    buffer: &uniform,
                    offset: u64::from(offset) * 4,
                    size: gpu::BufferSize::new(u64::from(size) * 4),
                }),
            }];
            for (i, &key) in rest[..p.textures].iter().enumerate() {
                if key == id {
                    return Err("Render target feedback loop".into());
                }
                let src = self.images.get(&key).ok_or("Missing texture")?;
                entries.push(gpu::BindGroupEntry {
                    binding: i as u32 * 2 + 1,
                    resource: gpu::BindingResource::TextureView(&src.view),
                });
                entries.push(gpu::BindGroupEntry {
                    binding: i as u32 * 2 + 2,
                    resource: gpu::BindingResource::Sampler(&src.sampler),
                });
            }
            commands = &rest[p.textures..];
            let group = frame.device.create_bind_group(&gpu::BindGroupDescriptor {
                label: None,
                layout: &p.layout,
                entries: &entries,
            });
            pass.set_pipeline(&p.pipeline);
            pass.set_bind_group(0, &group, &[]);
            let attr = self.buffers.get(&vertex).ok_or("Missing vertex data")?;
            let matrices = self.buffers.get(&instance).ok_or("Missing instance data")?;
            let end = start.checked_add(count).ok_or("Invalid draw range")?;
            if matrices.size() < u64::from(n) * 64 {
                return Err("Insufficient instances".into());
            }
            pass.set_vertex_buffer(0, attr.slice(..));
            pass.set_vertex_buffer(1, matrices.slice(..));
            if index == 0 {
                if attr.size() < u64::from(end) * p.stride {
                    return Err("Insufficient vertices".into());
                }
                pass.draw(start..end, 0..n);
            } else {
                let ix = self.buffers.get(&index).ok_or("Missing index data")?;
                if ix.size() < u64::from(end) * 4 {
                    return Err("Insufficient indices".into());
                }
                pass.set_index_buffer(ix.slice(..), gpu::IndexFormat::Uint32);
                pass.draw_indexed(start..end, 0, 0..n);
            }
        }
        Ok(())
    }
}
