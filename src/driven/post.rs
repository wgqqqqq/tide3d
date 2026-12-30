//! An optional linear HDR resolve, reduced-resolution bloom and one output transform.
use super::gpu;
use crate::Frame;
use gpu::util::DeviceExt;

pub(super) const HDR: gpu::TextureFormat = gpu::TextureFormat::Rgba16Float;

/// Effects are disabled until requested. The normal path keeps no HDR targets.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PostProcess {
    pub enabled: bool,
    pub exposure: f32,
    pub bloom: f32,
    pub threshold: f32,
}

impl Default for PostProcess {
    fn default() -> Self {
        Self {
            enabled: false,
            exposure: 1.,
            bloom: 0.,
            threshold: 1.,
        }
    }
}
impl PostProcess {
    /// Start an HDR chain with an ACES-style fitted display curve.
    pub fn aces() -> Self {
        Self {
            enabled: true,
            ..Self::default()
        }
    }
    pub fn exposure(mut self, value: f32) -> Self {
        self.exposure = value;
        self
    }
    pub fn bloom(mut self, strength: f32) -> Self {
        self.bloom = strength;
        self
    }
    pub fn threshold(mut self, linear: f32) -> Self {
        self.threshold = linear;
        self
    }
    fn validate(&self) -> Result<(), String> {
        if [self.exposure, self.bloom, self.threshold]
            .iter()
            .any(|&v| !v.is_finite() || v < 0.)
        {
            return Err("Exposure, bloom and threshold must be finite and nonnegative".into());
        }
        Ok(())
    }
}
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(super) enum Mode {
    #[default]
    Off,
    Hdr,
    Bloom,
}

struct Draw {
    pipeline: gpu::RenderPipeline,
    inputs: gpu::BindGroup,
}

impl Draw {
    fn run(&self, encoder: &mut gpu::CommandEncoder, out: &gpu::TextureView) {
        let mut pass = encoder.begin_render_pass(&gpu::RenderPassDescriptor {
            label: Some("Tide3D fullscreen pass"),
            color_attachments: &[Some(gpu::RenderPassColorAttachment {
                view: out,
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

struct Bloom {
    a: gpu::TextureView,
    b: gpu::TextureView,
    extract: Draw,
    x: Draw,
    y: Draw,
}

pub(super) struct Chain {
    pub scene: gpu::TextureView,
    size: (u32, u32),
    output: gpu::TextureFormat,
    bloom: Option<Bloom>,
    display: Draw,
    settings: gpu::Buffer,
    last: [f32; 4],
}

impl Chain {
    pub fn prepare(
        chain: &mut Option<Self>,
        frame: &Frame<'_>,
        settings: PostProcess,
    ) -> Result<(), String> {
        if !settings.enabled || frame.size.0 == 0 || frame.size.1 == 0 {
            *chain = None;
            return Ok(());
        }
        settings.validate()?;
        let params = [
            settings.exposure,
            settings.bloom,
            settings.threshold,
            u32::from(frame.format.is_srgb()) as f32,
        ];
        if let Some(p) = chain
            && p.size == frame.size
            && p.output == frame.format
            && p.bloom.is_some() == (settings.bloom > 0.)
        {
            if p.last != params {
                frame
                    .queue
                    .write_buffer(&p.settings, 0, bytemuck::cast_slice(&params));
                p.last = params;
            }
            return Ok(());
        }
        *chain = Some(Self::new(frame, params));
        Ok(())
    }
    fn new(frame: &Frame<'_>, params: [f32; 4]) -> Self {
        let device = frame.device;
        let size = frame.size;
        let texture = |label, divisor| {
            device
                .create_texture(&gpu::TextureDescriptor {
                    label: Some(label),
                    size: gpu::Extent3d {
                        width: size.0.div_ceil(divisor),
                        height: size.1.div_ceil(divisor),
                        depth_or_array_layers: 1,
                    },
                    mip_level_count: 1,
                    sample_count: 1,
                    dimension: gpu::TextureDimension::D2,
                    format: HDR,
                    usage: gpu::TextureUsages::TEXTURE_BINDING
                        | gpu::TextureUsages::RENDER_ATTACHMENT,
                    view_formats: &[],
                })
                .create_view(&Default::default())
        };
        let settings = device.create_buffer_init(&gpu::util::BufferInitDescriptor {
            label: Some("HDR output settings"),
            contents: bytemuck::cast_slice(&params),
            usage: gpu::BufferUsages::UNIFORM | gpu::BufferUsages::COPY_DST,
        });
        let sampler = device.create_sampler(&gpu::SamplerDescriptor {
            mag_filter: gpu::FilterMode::Linear,
            min_filter: gpu::FilterMode::Linear,
            ..Default::default()
        });
        let entry = |binding, ty| gpu::BindGroupLayoutEntry {
            binding,
            ty,
            visibility: gpu::ShaderStages::FRAGMENT,
            count: None,
        };
        let input = gpu::BindingType::Texture {
            sample_type: gpu::TextureSampleType::Float { filterable: true },
            view_dimension: gpu::TextureViewDimension::D2,
            multisampled: false,
        };
        let group = device.create_bind_group_layout(&gpu::BindGroupLayoutDescriptor {
            label: Some("Post-process inputs"),
            entries: &[
                entry(0, input),
                entry(1, input),
                entry(
                    2,
                    gpu::BindingType::Sampler(gpu::SamplerBindingType::Filtering),
                ),
                entry(
                    3,
                    gpu::BindingType::Buffer {
                        ty: gpu::BufferBindingType::Uniform,
                        has_dynamic_offset: false,
                        min_binding_size: None,
                    },
                ),
            ],
        });
        let layout = device.create_pipeline_layout(&gpu::PipelineLayoutDescriptor {
            label: Some("Post processing"),
            bind_group_layouts: &[Some(&group)],
            ..Default::default()
        });
        let shader = device.create_shader_module(gpu::include_wgsl!("post.wgsl"));
        let draw = |name, format, source: &gpu::TextureView, glow: &gpu::TextureView| {
            let pipeline = device.create_render_pipeline(&gpu::RenderPipelineDescriptor {
                label: Some(name),
                layout: Some(&layout),
                vertex: gpu::VertexState {
                    module: &shader,
                    entry_point: Some("triangle"),
                    buffers: &[],
                    compilation_options: Default::default(),
                },
                fragment: Some(gpu::FragmentState {
                    module: &shader,
                    entry_point: Some(name),
                    targets: &[Some(gpu::ColorTargetState::from(format))],
                    compilation_options: Default::default(),
                }),
                primitive: Default::default(),
                depth_stencil: None,
                multisample: Default::default(),
                multiview_mask: None,
                cache: None,
            });
            let inputs = device.create_bind_group(&gpu::BindGroupDescriptor {
                label: Some(name),
                layout: &group,
                entries: &[
                    gpu::BindGroupEntry {
                        binding: 0,
                        resource: gpu::BindingResource::TextureView(source),
                    },
                    gpu::BindGroupEntry {
                        binding: 1,
                        resource: gpu::BindingResource::TextureView(glow),
                    },
                    gpu::BindGroupEntry {
                        binding: 2,
                        resource: gpu::BindingResource::Sampler(&sampler),
                    },
                    gpu::BindGroupEntry {
                        binding: 3,
                        resource: settings.as_entire_binding(),
                    },
                ],
            });
            Draw { pipeline, inputs }
        };
        let scene = texture("HDR scene", 1);
        let bloom = (params[1] > 0.).then(|| {
            let a = texture("Bloom A", 4);
            let b = texture("Bloom B", 4);
            Bloom {
                extract: draw("prefilter", HDR, &scene, &scene),
                x: draw("horizontal", HDR, &a, &a),
                y: draw("vertical", HDR, &b, &b),
                a,
                b,
            }
        });
        let display = draw(
            "display",
            frame.format,
            &scene,
            bloom.as_ref().map_or(&scene, |b| &b.a),
        );
        Self {
            scene,
            size,
            output: frame.format,
            bloom,
            display,
            settings,
            last: params,
        }
    }
    pub fn mode(&self) -> Mode {
        if self.bloom.is_some() {
            Mode::Bloom
        } else {
            Mode::Hdr
        }
    }
    pub fn bloom(&self, encoder: &mut gpu::CommandEncoder) {
        let b = self.bloom.as_ref().unwrap();
        b.extract.run(encoder, &b.a);
        b.x.run(encoder, &b.b);
        b.y.run(encoder, &b.a);
    }
    pub fn display(&self, encoder: &mut gpu::CommandEncoder, target: &gpu::TextureView) {
        self.display.run(encoder, target)
    }
}

#[test]
fn effects_are_optional_and_reject_bad_inputs() {
    assert!(!PostProcess::default().enabled);
    assert!(PostProcess::aces().exposure(f32::NAN).validate().is_err());
    assert!(PostProcess::aces().bloom(-0.01).validate().is_err());
    assert!(
        PostProcess::aces()
            .bloom(0.4)
            .threshold(0.)
            .validate()
            .is_ok()
    );
}

/// Reduce the opaque transmission image in linear light before drawing glass.
/// Each bind group exposes a single mip so the adjacent output can be attached
/// without a resource conflict. No compute support is required for Direct.
pub(super) struct TransmissionMips {
    pub all: gpu::TextureView,
    pub first: gpu::TextureView,
    steps: Vec<(Draw, gpu::TextureView)>,
}

impl TransmissionMips {
    pub fn pipeline(device: &gpu::Device) -> gpu::RenderPipeline {
        let shader = device.create_shader_module(gpu::include_wgsl!("post.wgsl"));
        device.create_render_pipeline(&gpu::RenderPipelineDescriptor {
            label: Some("Transmission mip reduction"),
            layout: None,
            vertex: gpu::VertexState {
                module: &shader,
                entry_point: Some("triangle"),
                buffers: &[],
                compilation_options: Default::default(),
            },
            fragment: Some(gpu::FragmentState {
                module: &shader,
                entry_point: Some("downsample"),
                targets: &[Some(gpu::ColorTargetState::from(HDR))],
                compilation_options: Default::default(),
            }),
            primitive: Default::default(),
            depth_stencil: None,
            multisample: Default::default(),
            multiview_mask: None,
            cache: None,
        })
    }

    pub fn new(
        device: &gpu::Device,
        texture: &gpu::Texture,
        sampler: &gpu::Sampler,
        pipeline: &gpu::RenderPipeline,
    ) -> Self {
        let layout = pipeline.get_bind_group_layout(0);
        let mip = |level| {
            texture.create_view(&gpu::TextureViewDescriptor {
                base_mip_level: level,
                mip_level_count: Some(1),
                ..Default::default()
            })
        };
        let first = mip(0);
        let mut source = first.clone();
        let steps = (1..texture.mip_level_count())
            .map(|level| {
                let inputs = device.create_bind_group(&gpu::BindGroupDescriptor {
                    label: Some("Transmission mip source"),
                    layout: &layout,
                    entries: &[
                        gpu::BindGroupEntry {
                            binding: 0,
                            resource: gpu::BindingResource::TextureView(&source),
                        },
                        gpu::BindGroupEntry {
                            binding: 2,
                            resource: gpu::BindingResource::Sampler(sampler),
                        },
                    ],
                });
                source = mip(level);
                (
                    Draw {
                        pipeline: pipeline.clone(),
                        inputs,
                    },
                    source.clone(),
                )
            })
            .collect();
        Self {
            all: texture.create_view(&Default::default()),
            first,
            steps,
        }
    }

    pub fn encode(&self, encoder: &mut gpu::CommandEncoder) {
        for (draw, dst) in &self.steps {
            draw.run(encoder, dst);
        }
    }
}
