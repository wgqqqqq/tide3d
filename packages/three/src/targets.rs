//! ShaderMaterial passes keep attachments on the same WebGPU device as the
//! ordinary scene renderer. Texture handles, never pixel readbacks, connect passes.
mod cache;
#[cfg(all(test, feature = "live-targets", not(target_arch = "wasm32")))]
mod cache_gpu;
#[cfg(any(target_arch = "wasm32", feature = "live-targets"))]
mod patch;
mod pyramid;
use std::{collections::HashMap, sync::Mutex};
use tide3d::{
    Frame,
    wgpu::{self as gpu, util::DeviceExt},
};

type Format = gpu::TextureFormat;
type Result<T> = std::result::Result<T, String>;

// See TargetPasses.#program. Disabled depth testing also disables writes,
// unlike an explicit AlwaysDepth comparison with depthWrite enabled.
fn depth_state(flags: u32) -> (bool, gpu::CompareFunction) {
    use gpu::CompareFunction as C;
    if flags & 16 == 0 {
        return (false, C::Always);
    }
    let three_depth = ((flags >> 11) & 7) ^ 3;
    let compare = [
        C::Never,
        C::Always,
        C::Less,
        C::LessEqual,
        C::Equal,
        C::GreaterEqual,
        C::Greater,
        C::NotEqual,
    ][three_depth as usize];
    (flags & 8 != 0, compare)
}

struct Program {
    outputs: usize,
    blended: bool,
    pipeline: gpu::RenderPipeline,
    layout: gpu::BindGroupLayout,
    textures: usize,
    format: Format,
    depth: bool,
    samples: u32,
    stride: u64,
    instance_stride: u64,
}
struct Image {
    pyramid: Option<pyramid::Pyramid>,
    outputs: usize,
    // Sampling always reads the resolved, single-sample view.
    view: gpu::TextureView,
    msaa: Option<gpu::TextureView>,
    sampler: gpu::Sampler,
    depth: Option<gpu::TextureView>,
    format: Format,
    size: (u32, u32),
    target: bool,
}

#[derive(Default)]
pub struct Targets {
    screen_depth: Mutex<Option<gpu::TextureView>>,
    passes: Mutex<cache::Cache>,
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
    /// Cumulative standalone ShaderPass hits, uniform buffers created, bytes
    /// initialized, bind groups created and bind groups reused. Excludes clears
    /// and mixed layers. Counts encoding work, not successful GPU submissions.
    #[cfg(feature = "frame-tape")]
    pub fn pass_stats(&self) -> [u64; 5] {
        self.passes.lock().unwrap().stats
    }

    fn invalidate_passes(&mut self, id: u32) {
        self.passes.get_mut().unwrap().invalidate(id);
    }

    /// Native hosts aggregate all submitted passes into a single frame report.
    #[cfg(feature = "live-targets")]
    pub fn count(&self, commands: &[u32]) -> Result<(usize, usize)> {
        let (draws, instances, _) = self.workload(commands)?;
        Ok((draws, instances))
    }

    #[cfg(feature = "live-targets")]
    #[inline]
    pub(super) fn workload(&self, mut commands: &[u32]) -> Result<(usize, usize, u64)> {
        let mut vertices = 0u64;
        let (mut draws, mut instances) = (0, 0usize);
        while let Some(key) = commands.first() {
            let p = self.programs.get(key).ok_or("Missing shader")?;
            let (row, rest) = commands
                .split_at_checked(9 + p.textures)
                .ok_or("Truncated draw")?;
            vertices = vertices.saturating_add(u64::from(row[5]) * u64::from(row[6]));
            draws += 1;
            instances = instances
                .checked_add(row[6] as usize)
                .ok_or("Too many instances")?;
            commands = rest;
        }
        Ok((draws, instances, vertices))
    }
    #[cfg(any(target_arch = "wasm32", feature = "live-targets"))]
    pub fn release(&mut self, id: u32) {
        #[cfg(feature = "frame-tape")]
        super::tape::record(|| super::tape::Op::Release(id));
        self.invalidate_passes(id);
        self.images.remove(&id);
        self.buffers.remove(&id);
        self.programs.remove(&id);
    }
    pub fn buffer(&mut self, device: &gpu::Device, id: u32, bytes: &[u8]) -> Result<()> {
        #[cfg(feature = "frame-tape")]
        super::tape::record(|| super::tape::Op::Buffer(id, bytes.to_vec()));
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
        if self.buffers.insert(id, buffer).is_some() {
            self.invalidate_passes(id);
        }
        Ok(())
    }
    fn install_image(&mut self, id: u32, image: Image) {
        if self.images.insert(id, image).is_some() {
            self.invalidate_passes(id);
        }
    }
    pub fn image(
        &mut self,
        device: &gpu::Device,
        queue: &gpu::Queue,
        [id, w, h, flags]: [u32; 4],
        data: &[u8],
    ) -> Result<()> {
        #[cfg(feature = "frame-tape")]
        super::tape::record(|| super::tape::Op::Image([id, w, h, flags], data.to_vec()));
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
        let samples = if flags & 64 != 0 { 4 } else { 1 };
        if samples != 1 && !target {
            return Err("Multisampling requires a render target".into());
        }
        if flags & (super::mips::MANUAL | super::mips::SINGLE | super::mips::AUTOMATIC) != 0 {
            let (view, sampler) = super::mips::uploaded(device, queue, w, h, flags, data)?;
            self.install_image(
                id,
                Image {
                    pyramid: None,
                    outputs: 1,
                    view,
                    msaa: None,
                    sampler,
                    depth: None,
                    format,
                    size: (w, h),
                    target: false,
                },
            );
            return Ok(());
        }
        let levels = if target && flags & (1 << 18) != 0 {
            w.max(h).ilog2() + 1
        } else {
            1
        };
        let make = |format, usage, sample_count, mip_level_count| {
            device.create_texture(&gpu::TextureDescriptor {
                label: Some("three texture"),
                size,
                mip_level_count,
                sample_count,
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
            1,
            levels,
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
        let scratch =
            |format| make(format, attachment, samples, 1).create_view(&Default::default());
        let msaa = (samples != 1).then(|| scratch(format));
        let depth = (flags & 4 != 0).then(|| scratch(Format::Depth32Float));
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
            mipmap_filter: gpu::MipmapFilterMode::Linear,
            address_mode_u: wrap,
            address_mode_v: wrap,
            ..Default::default()
        });
        self.install_image(
            id,
            Image {
                outputs: 1 + ((flags >> 16) & 3) as usize,
                pyramid: (levels > 1)
                    .then(|| pyramid::Pyramid::new(device, &texture, format, &sampler)),
                view: texture.create_view(&gpu::TextureViewDescriptor {
                    mip_level_count: Some(1),
                    ..Default::default()
                }),
                msaa,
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
        #[cfg(feature = "frame-tape")]
        super::tape::record(|| super::tape::Op::Program(vs.into(), fs.into(), params.to_vec()));
        let &[id, target, flags, count, ref widths @ ..] = params else {
            return Err("Missing program header".into());
        };
        if count > 8 || widths.len() > 8 || widths.is_empty() {
            return Err("Shader attribute or texture count unsupported".into());
        }
        let image = if target == 0 {
            None
        } else {
            Some(self.images.get(&target).ok_or("Missing attachment")?)
        };
        let format = image.map_or(canvas, |i| i.format);
        // Old mixed passes always used four samples. Bit 14 opts into
        // sharing a single-sampled camera, independent of shader targets.
        let mixed = flags & 128 != 0;
        let outputs = image.map_or(1, |i| i.outputs);
        if mixed && outputs > 1 {
            return Err("MRT requires a standalone shader pass".into());
        }
        let msaa = if mixed {
            flags & (1 << 14) == 0
        } else {
            image.is_some_and(|i| i.msaa.is_some())
        };
        let samples = if msaa { 4 } else { 1 };
        let alpha_to_coverage = flags & (1 << 15) != 0;
        if alpha_to_coverage && !msaa {
            return Err("Alpha-to-coverage requires multisampling".into());
        }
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
        // The low byte is the component count. Bit 8 puts a custom
        // attribute in the instance stream, following the four matrix columns.
        let mut instance =
            gpu::vertex_attr_array![8=>Float32x4,9=>Float32x4,10=>Float32x4,11=>Float32x4].to_vec();
        let mut instance_stride = 64;
        let mut attributes = Vec::new();
        let mut stride = 0;
        for (location, &width) in widths.iter().enumerate() {
            use gpu::VertexFormat::*;
            let format = match width & !0x100 {
                1 => Float32,
                2 => Float32x2,
                3 => Float32x3,
                4 => Float32x4,
                _ => return Err("Invalid attribute width".into()),
            };
            let (stream, offset) = if width & 0x100 != 0 {
                (&mut instance, &mut instance_stride)
            } else {
                (&mut attributes, &mut stride)
            };
            stream.push(gpu::VertexAttribute {
                offset: *offset,
                format,
                shader_location: location as u32,
            });
            *offset += format.size();
        }
        if stride == 0 {
            return Err("Shader requires vertex attributes".into());
        }
        let buffers = [
            Some(gpu::VertexBufferLayout {
                array_stride: stride,
                step_mode: gpu::VertexStepMode::Vertex,
                attributes: &attributes,
            }),
            Some(gpu::VertexBufferLayout {
                array_stride: instance_stride,
                step_mode: gpu::VertexStepMode::Instance,
                attributes: &instance,
            }),
        ];
        let depth = mixed || flags & 4 != 0;
        let (depth_write, depth_compare) = depth_state(flags);
        // Match three.js normal and additive blending, including independent alpha.
        let premultiplied = flags & 1024 != 0;
        let blend = if flags & 256 != 0 {
            let sum = gpu::BlendComponent {
                src_factor: gpu::BlendFactor::One,
                dst_factor: gpu::BlendFactor::One,
                operation: gpu::BlendOperation::Add,
            };
            Some(gpu::BlendState {
                color: gpu::BlendComponent {
                    src_factor: if premultiplied {
                        gpu::BlendFactor::One
                    } else {
                        gpu::BlendFactor::SrcAlpha
                    },
                    ..sum
                },
                alpha: sum,
            })
        } else if flags & 32 != 0 {
            Some(if premultiplied {
                gpu::BlendState::PREMULTIPLIED_ALPHA_BLENDING
            } else {
                gpu::BlendState::ALPHA_BLENDING
            })
        } else {
            None
        };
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
                depth_write_enabled: Some(depth_write),
                depth_compare: Some(depth_compare),
                stencil: Default::default(),
                bias: Default::default(),
            }),
            multisample: gpu::MultisampleState {
                count: samples,
                alpha_to_coverage_enabled: alpha_to_coverage,
                ..Default::default()
            },
            fragment: Some(gpu::FragmentState {
                module: &fragment,
                entry_point: None,
                compilation_options: Default::default(),
                targets: &vec![
                    Some(gpu::ColorTargetState {
                        format,
                        blend,
                        write_mask: if flags & 512 == 0 {
                            gpu::ColorWrites::ALL
                        } else {
                            gpu::ColorWrites::empty()
                        },
                    });
                    outputs
                ],
            }),
            multiview_mask: None,
            cache: None,
        });
        if self.programs.contains_key(&id) {
            self.invalidate_passes(id);
        }
        self.programs.insert(
            id,
            Program {
                outputs,
                blended: flags & (32 | 256) != 0,
                pipeline,
                layout,
                textures: count as usize,
                format,
                depth,
                samples,
                stride,
                instance_stride,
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

    /// The native host currently submits one encoder per camera.
    #[cfg(feature = "live-targets")]
    pub fn scene(
        &self,
        bridge: &mut super::Bridge,
        id: u32,
        view: &[f32],
        palette: &[f32],
    ) -> Result<()> {
        let mut encoder = bridge.device.create_command_encoder(&Default::default());
        self.encode_scene(bridge, &mut encoder, id, view, palette)?;
        bridge.queue.submit([encoder.finish()]);
        Ok(())
    }

    /// Record a lit camera into a host encoder. CPU-side scene edits can
    /// overwrite shared GPU buffers, so submit before editing the bridge.
    #[cfg(any(target_arch = "wasm32", feature = "live-targets"))]
    pub(super) fn encode_scene(
        &self,
        bridge: &mut super::Bridge,
        encoder: &mut gpu::CommandEncoder,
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
        #[cfg(feature = "frame-tape")]
        super::tape::target(id);
        // A fractional suffix cannot occur in the integral transparent-order trailer.
        let planar = if let [.., key, -12.5] = view {
            let src = self
                .images
                .get(&(*key as u32))
                .filter(|src| {
                    src.target
                        && src.format == Format::Rgba16Float
                        && *key != id as f32
                        && key.fract() == 0.
                        && *key > 0.
                })
                .ok_or("Invalid planar reflection source")?;
            let sampled = src.pyramid.as_ref().map_or(&src.view, |p| &p.sampled);
            Some(bridge.renderer.replace_projector(&device, sampled.clone()))
        } else {
            None
        };
        let result = bridge.draw(
            Frame {
                device: &device,
                queue: &queue,
                target: &image.view,
                format: image.format,
                size: image.size,
                encoder,
            },
            view,
            palette,
        );
        if let Some(prior) = planar {
            bridge.renderer.set_projector(&device, prior);
        }
        result?;
        if let Some(pyramid) = &image.pyramid {
            pyramid.encode(encoder);
        }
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

    pub fn draw(&self, frame: Frame<'_>, id: u32, commands: &[u32], data: &[f32]) -> Result<()> {
        #[cfg(feature = "frame-tape")]
        super::tape::record(|| super::tape::Op::Pass(id, commands.to_vec(), data.to_vec()));
        let image = self.images.get(&id);
        let msaa = image.and_then(|i| i.msaa.as_ref());
        let samples = if msaa.is_some() { 4 } else { 1 };
        // Old frozen passes had no presentation depth flag. Preserve those layouts.
        let screen_depth = if id == 0
            && commands
                .first()
                .and_then(|key| self.programs.get(key))
                .is_some_and(|p| p.depth)
        {
            let mut cache = self
                .screen_depth
                .lock()
                .map_err(|_| "Screen depth unavailable")?;
            let (width, height) = frame.size;
            if cache
                .as_ref()
                .is_none_or(|v| v.texture().width() != width || v.texture().height() != height)
            {
                *cache = Some(
                    frame
                        .device
                        .create_texture(&gpu::TextureDescriptor {
                            label: Some("three canvas depth"),
                            size: gpu::Extent3d {
                                width,
                                height,
                                depth_or_array_layers: 1,
                            },
                            mip_level_count: 1,
                            sample_count: 1,
                            dimension: gpu::TextureDimension::D2,
                            format: Format::Depth32Float,
                            usage: gpu::TextureUsages::RENDER_ATTACHMENT,
                            view_formats: &[],
                        })
                        .create_view(&Default::default()),
                );
            }
            cache.clone()
        } else {
            None
        };
        let depth = screen_depth
            .as_ref()
            .or_else(|| image.and_then(|i| i.depth.as_ref()));
        let clear = data
            .first_chunk::<4>()
            .ok_or("Missing clear color")?
            .map(f64::from);
        let target = cache::Attachment {
            id,
            format: frame.format,
            depth: depth.is_some(),
            samples,
            size: frame.size,
        };
        let bytes = bytemuck::cast_slice(data);
        let mut cache = self.passes.lock().map_err(|_| "Pass cache unavailable")?;
        let mut prepared = None;
        let layer = if let Some(layer) = cache.lookup(target, commands, bytes) {
            layer
        } else {
            prepared.insert(self.prepare(
                frame.device,
                id,
                frame.format,
                depth.is_some(),
                samples,
                commands,
                data,
            )?)
        };
        let outputs = image.map_or(1, |i| i.outputs);
        let mut colors = [const { None }; 4];
        for (index, color) in colors.iter_mut().take(outputs).enumerate() {
            let (view, multi) = if index == 0 {
                (frame.target, msaa)
            } else {
                let sibling = id
                    .checked_add(index as u32)
                    .and_then(|key| self.images.get(&key))
                    .filter(|s| {
                        s.target
                            && s.size == frame.size
                            && s.format == frame.format
                            && s.msaa.is_some() == msaa.is_some()
                    })
                    .ok_or("Mismatched MRT attachment")?;
                (&sibling.view, sibling.msaa.as_ref())
            };
            *color = Some(gpu::RenderPassColorAttachment {
                view: multi.unwrap_or(view),
                resolve_target: multi.map(|_| view),
                depth_slice: None,
                ops: gpu::Operations {
                    load: gpu::LoadOp::Clear(gpu::Color {
                        r: clear[0],
                        g: clear[1],
                        b: clear[2],
                        a: clear[3],
                    }),
                    store: if msaa.is_some() {
                        gpu::StoreOp::Discard
                    } else {
                        gpu::StoreOp::Store
                    },
                },
            });
        }
        let mut pass = frame.encoder.begin_render_pass(&gpu::RenderPassDescriptor {
            color_attachments: &colors[..outputs],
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
        for draw in &layer.draws {
            draw.encode(&mut pass);
        }
        drop(pass);
        for index in 0..outputs {
            if let Some(pyramid) = self
                .images
                .get(&(id + index as u32))
                .and_then(|i| i.pyramid.as_ref())
            {
                pyramid.encode(frame.encoder);
            }
        }
        if let Some(layer) = prepared {
            cache.insert(target, commands, bytes, layer);
        }
        Ok(())
    }

    // Prepare all bindings before the host opens the scene pass. Native
    // presentation is deferred, so retain these exact buffer revisions.
    #[cfg(any(target_arch = "wasm32", feature = "live-targets"))]
    pub fn stage_layer(
        &self,
        bridge: &mut super::Bridge,
        canvas: Format,
        id: u32,
        commands: &[u32],
        data: &[f32],
    ) -> Result<()> {
        #[cfg(feature = "frame-tape")]
        super::tape::record(|| {
            super::tape::Op::Unsupported("Mixed shader layers are not supported by frame tape")
        });
        let format = if id == 0 {
            canvas
        } else {
            self.images
                .get(&id)
                .filter(|i| i.target)
                .ok_or("Missing scene attachment")?
                .format
        };
        bridge.layer = None;
        let samples = commands
            .first()
            .and_then(|id| self.programs.get(id))
            .map_or(1, |p| p.samples);
        bridge.layer =
            Some(self.prepare(&bridge.device, id, format, true, samples, commands, data)?);
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    fn prepare(
        &self,
        device: &gpu::Device,
        id: u32,
        format: Format,
        depth: bool,
        samples: u32,
        mut commands: &[u32],
        data: &[f32],
    ) -> Result<Layer> {
        if data.len() < 4 {
            return Err("Missing pass header".into());
        }
        let mut draws = Vec::new();
        if commands.is_empty() {
            return Ok(Layer {
                draws,
                #[cfg(any(target_arch = "wasm32", feature = "live-targets"))]
                samples,
            });
        }
        let uniform = device.create_buffer_init(&gpu::util::BufferInitDescriptor {
            label: Some("three pass uniforms"),
            contents: bytemuck::cast_slice(data),
            usage: gpu::BufferUsages::UNIFORM,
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
            if p.outputs != self.images.get(&id).map_or(1, |image| image.outputs)
                || p.format != format
                || p.samples != samples
                || p.depth != depth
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
                if key >= id && key - id < p.outputs as u32 {
                    return Err("Render target feedback loop".into());
                }
                let src = self.images.get(&key).ok_or("Missing texture")?;
                entries.push(gpu::BindGroupEntry {
                    binding: i as u32 * 2 + 1,
                    resource: gpu::BindingResource::TextureView(
                        src.pyramid.as_ref().map_or(&src.view, |p| &p.sampled),
                    ),
                });
                entries.push(gpu::BindGroupEntry {
                    binding: i as u32 * 2 + 2,
                    resource: gpu::BindingResource::Sampler(&src.sampler),
                });
            }
            commands = &rest[p.textures..];
            let group = device.create_bind_group(&gpu::BindGroupDescriptor {
                label: None,
                layout: &p.layout,
                entries: &entries,
            });
            let attr = self.buffers.get(&vertex).ok_or("Missing vertex data")?;
            let matrices = self.buffers.get(&instance).ok_or("Missing instance data")?;
            let end = start.checked_add(count).ok_or("Invalid draw range")?;
            if matrices.size() < u64::from(n) * p.instance_stride {
                return Err("Insufficient instances".into());
            }

            let indices = if index == 0 {
                if attr.size() < u64::from(end) * p.stride {
                    return Err("Insufficient vertices".into());
                }
                None
            } else {
                let ix = self.buffers.get(&index).ok_or("Missing index data")?;
                if ix.size() < u64::from(end) * 4 {
                    return Err("Insufficient indices".into());
                }
                Some(ix.clone())
            };
            draws.push(PreparedDraw {
                pipeline: p.pipeline.clone(),
                group,
                vertex: attr.clone(),
                instance: matrices.clone(),
                indices,
                range: start..end,
                n,
                blended: p.blended,
            });
        }
        Ok(Layer {
            draws,
            #[cfg(any(target_arch = "wasm32", feature = "live-targets"))]
            samples,
        })
    }
}

pub(super) struct Layer {
    #[cfg(any(target_arch = "wasm32", feature = "live-targets"))]
    pub(super) samples: u32,
    pub(super) draws: Vec<PreparedDraw>,
}
pub(super) struct PreparedDraw {
    pipeline: gpu::RenderPipeline,
    group: gpu::BindGroup,
    vertex: gpu::Buffer,
    instance: gpu::Buffer,
    indices: Option<gpu::Buffer>,
    range: std::ops::Range<u32>,
    pub(super) n: u32,
    pub(super) blended: bool,
}
impl PreparedDraw {
    pub(super) fn encode(&self, pass: &mut gpu::RenderPass<'_>) {
        pass.set_pipeline(&self.pipeline);
        pass.set_bind_group(0, &self.group, &[]);
        pass.set_vertex_buffer(0, self.vertex.slice(..));
        pass.set_vertex_buffer(1, self.instance.slice(..));
        if let Some(index) = &self.indices {
            pass.set_index_buffer(index.slice(..), gpu::IndexFormat::Uint32);
            pass.draw_indexed(self.range.clone(), 0, 0..self.n);
        } else {
            pass.draw(self.range.clone(), 0..self.n);
        }
    }
}

#[test]
fn three_depth_state() {
    use gpu::CompareFunction as C;
    assert_eq!(depth_state(16 | 8), (true, C::LessEqual));
    assert_eq!(depth_state(8), (false, C::Always));
    assert_eq!(depth_state(16 | ((1 ^ 3) << 11)), (false, C::Always));
    assert_eq!(depth_state(16 | 8 | ((1 ^ 3) << 11)), (true, C::Always));
    assert_eq!(depth_state(16 | (3 << 11)), (false, C::Never));
    assert_eq!(depth_state(16 | ((7 ^ 3) << 11)), (false, C::NotEqual));
}

#[cfg(all(test, feature = "live-targets", not(target_arch = "wasm32")))]
pub(super) fn check_retirement(device: &gpu::Device, queue: &gpu::Queue) {
    cache_gpu::check(device, queue);
    let mut targets = Targets::default();
    for i in 1..=32 {
        targets.image(device, queue, [i, 4, 4, 1], &[]).unwrap();
        targets.image(device, queue, [i, 8, 8, 1], &[]).unwrap();
        targets.buffer(device, i + 100, &[0; 16]).unwrap();
        assert_eq!((targets.images.len(), targets.buffers.len()), (1, 1));
        for id in [i, i + 100, i] {
            targets.release(id);
        }
        assert!(targets.images.is_empty() && targets.buffers.is_empty());
    }
}
