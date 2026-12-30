use super::{STRIDE, Usage, gpu};
use crate::{
    App, Mat4, Texture, Vec3, Vertex,
    lighting::{LightBuffer, Lighting, StandardMaterial},
};
use gpu::util::DeviceExt;

use super::SAMPLES;
const DEPTH: gpu::TextureFormat = gpu::TextureFormat::Depth32Float;

#[repr(C)]
#[derive(Clone, Copy, bytemuck::Pod, bytemuck::Zeroable)]
struct View {
    clip: [f32; 16],
    eye: [f32; 4],
    // Physical width, height, LOD threshold and sRGB output flag.
    settings: [f32; 4],
    shadow_clip: [[f32; 16]; 3],
    environment: [f32; 4],
    fog: [f32; 8],
    sky: [f32; 4],
    ground: [f32; 4],
    ortho: [f32; 4],
    projector: [f32; 4],
    receivers: [u32; 8],
    vertex_colors: [u32; 8],
    options: [[u32; 32]; 8],
}

/// Host batches use one material per draw. Bitsets hold one flag per palette
/// entry so sharing a material never forces two objects to share shadow flags.
#[derive(Default)]
pub(crate) struct HostView {
    pub less_equal_depth: bool,
    pub exposure: Option<f32>,
    pub neutral: bool,
    pub linear_target: bool,
    pub fog_exp2: [f32; 4], // linear RGB, density
    pub sky: [f32; 4],
    pub ground: [f32; 4],
    pub ortho: [f32; 4],
    pub projector: [f32; 4],
    pub receivers: [u32; 8],
    pub vertex_colors: [u32; 8],
    pub options: [[u32; 32]; 8],
    pub casters: [u32; 8],
    pub shadow: Mat4,
    pub side: u32,
}

/// Only fixed pipeline state participates in this key. Animating opacity
/// and alphaTest or changing the texture never compiles a new pipeline.
#[derive(Default, Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(super) struct DrawState(u8);
impl DrawState {
    fn from_options(options: u32, less_equal_depth: bool) -> Self {
        let mut state = ((options >> 5) & 7) as u8;
        if options & (1 << 26) != 0 && state & 1 != 0 {
            state |= 8; // additive
        }
        // three.js accepts equal-depth fragments, including coplanar overlays.
        // Never set the far-depth vertex flag just to change the comparison.
        if less_equal_depth || options & (1 << 25) != 0 {
            state |= 16;
        }
        if options & (1 << 30) != 0 {
            state |= 32; // polygon offset
        }
        Self(state)
    }
    pub(super) fn blended(self) -> bool {
        self.0 & 1 != 0
    }
    fn blend(self) -> Option<gpu::BlendState> {
        self.blended().then(|| {
            let mut blend = gpu::BlendState::ALPHA_BLENDING;
            if self.0 & 8 != 0 {
                blend.color.dst_factor = gpu::BlendFactor::One;
            }
            blend
        })
    }
    fn compare(self) -> gpu::CompareFunction {
        if self.0 & 4 != 0 {
            gpu::CompareFunction::Always
        } else if self.0 & 16 != 0 {
            gpu::CompareFunction::LessEqual
        } else {
            gpu::CompareFunction::Less
        }
    }
}

enum Mode {
    Direct,
    Indirect,
    Shadow,
    ShadowCutout,
    Terrain,
}

struct Pipeline {
    format: gpu::TextureFormat,
    direct: gpu::RenderPipeline,
    indirect: Option<gpu::RenderPipeline>,
    variants: std::collections::HashMap<(DrawState, bool), gpu::RenderPipeline>,
}

struct Targets {
    size: (u32, u32),
    color: gpu::TextureView,
    depth: gpu::TextureView,
}

#[derive(Clone)]
pub(super) struct BaseMap {
    pub view: gpu::TextureView,
    pub group: gpu::BindGroup,
}

pub(super) struct Raster {
    pub(super) masked: bool,
    pub(super) view_group: gpu::BindGroup,
    pub(super) view_layout: gpu::BindGroupLayout,
    pub(super) source_layout: Option<gpu::BindGroupLayout>,
    pub(super) shader: gpu::ShaderModule,
    camera: gpu::Buffer,
    previous_view: Option<Box<View>>,
    lighting: LightBuffer,
    texture_layout: gpu::BindGroupLayout,
    sampler: gpu::Sampler,
    white: Option<BaseMap>,
    plain: gpu::Buffer,
    pipeline: Option<Pipeline>,
    targets: Option<Targets>,
    sample_depth: bool,
    shadow_clip: [Mat4; 3],
    cascades: u32,
    environment: crate::environment::Maps,
    projected: gpu::TextureView,
    depth: gpu::TextureView,
    fog: [f32; 8],
    shadow: Option<Shadow>,
    host: HostView,
}

struct Shadow {
    side: u32,
    pipeline: gpu::RenderPipeline,
    cutout: Option<gpu::RenderPipeline>,
    layers: Vec<Layer>,
}
struct Layer {
    depth: gpu::TextureView,
    camera: gpu::Buffer,
    group: gpu::BindGroup,
}
fn shadow_map(device: &gpu::Device, side: u32, layers: u32) -> gpu::Texture {
    device.create_texture(&gpu::TextureDescriptor {
        label: Some("directional shadow map"),
        size: gpu::Extent3d {
            width: side,
            height: side,
            depth_or_array_layers: layers,
        },
        mip_level_count: 1,
        sample_count: 1,
        dimension: gpu::TextureDimension::D2,
        format: DEPTH,
        usage: gpu::TextureUsages::TEXTURE_BINDING | gpu::TextureUsages::RENDER_ATTACHMENT,
        view_formats: &[],
    })
}

fn array(texture: &gpu::Texture) -> gpu::TextureView {
    texture.create_view(&gpu::TextureViewDescriptor {
        dimension: Some(gpu::TextureViewDimension::D2Array),
        ..Default::default()
    })
}
fn cube(binding: u32) -> gpu::BindGroupLayoutEntry {
    gpu::BindGroupLayoutEntry {
        binding,
        visibility: gpu::ShaderStages::FRAGMENT,
        ty: gpu::BindingType::Texture {
            sample_type: gpu::TextureSampleType::Float { filterable: true },
            view_dimension: gpu::TextureViewDimension::Cube,
            multisampled: false,
        },
        count: None,
    }
}

fn view_bind(
    device: &gpu::Device,
    view_layout: &gpu::BindGroupLayout,
    camera: &gpu::Buffer,
    lighting: &LightBuffer,
    depth: &gpu::TextureView,
    env: &crate::environment::Maps,
    projected: &gpu::TextureView,
) -> gpu::BindGroup {
    device.create_bind_group(&gpu::BindGroupDescriptor {
        label: Some("view"),
        layout: view_layout,
        entries: &[
            gpu::BindGroupEntry {
                binding: 0,
                resource: camera.as_entire_binding(),
            },
            gpu::BindGroupEntry {
                binding: 1,
                resource: lighting.buffer.as_entire_binding(),
            },
            gpu::BindGroupEntry {
                binding: 2,
                resource: gpu::BindingResource::TextureView(depth),
            },
            gpu::BindGroupEntry {
                binding: 3,
                resource: gpu::BindingResource::TextureView(&env.views[0]),
            },
            gpu::BindGroupEntry {
                binding: 4,
                resource: gpu::BindingResource::TextureView(&env.views[1]),
            },
            gpu::BindGroupEntry {
                binding: 6,
                resource: gpu::BindingResource::TextureView(projected),
            },
            gpu::BindGroupEntry {
                binding: 7,
                resource: gpu::BindingResource::TextureView(&env.transmission),
            },
        ],
    })
}
impl Raster {
    pub(super) fn new(device: &gpu::Device, capable: bool, masked: bool) -> Self {
        let mut wgsl = include_str!("shading.wgsl").to_owned();
        if capable {
            wgsl.push_str(include_str!("visibility.wgsl"));
            if masked {
                wgsl.push_str(include_str!("masked.wgsl"));
            }
            wgsl.push_str(include_str!("occlusion.wgsl"));
            wgsl.push_str(include_str!("clusters.wgsl"));
            wgsl.push_str(include_str!("terrain.wgsl"));
        }
        let shader = device.create_shader_module(gpu::ShaderModuleDescriptor {
            label: Some("Tide3D indexed instances"),
            source: gpu::ShaderSource::Wgsl(wgsl.into()),
        });
        let binding = |binding, visibility, ty| gpu::BindGroupLayoutEntry {
            binding,
            visibility,
            ty: gpu::BindingType::Buffer {
                ty,
                has_dynamic_offset: false,
                min_binding_size: None,
            },
            count: None,
        };
        let mut stages = gpu::ShaderStages::VERTEX_FRAGMENT;
        if capable {
            stages |= gpu::ShaderStages::COMPUTE;
        }
        let sampled = |binding| gpu::BindGroupLayoutEntry {
            binding,
            visibility: gpu::ShaderStages::FRAGMENT,
            ty: gpu::BindingType::Texture {
                sample_type: gpu::TextureSampleType::Float { filterable: true },
                view_dimension: gpu::TextureViewDimension::D2,
                multisampled: false,
            },
            count: None,
        };
        let view_layout = device.create_bind_group_layout(&gpu::BindGroupLayoutDescriptor {
            label: Some("view and fragment lighting"),
            entries: &[
                binding(0, stages, gpu::BufferBindingType::Uniform),
                binding(
                    1,
                    gpu::ShaderStages::FRAGMENT,
                    gpu::BufferBindingType::Uniform,
                ),
                gpu::BindGroupLayoutEntry {
                    binding: 2,
                    visibility: gpu::ShaderStages::FRAGMENT,
                    ty: gpu::BindingType::Texture {
                        sample_type: gpu::TextureSampleType::Depth,
                        view_dimension: gpu::TextureViewDimension::D2Array,
                        multisampled: false,
                    },
                    count: None,
                },
                cube(3),
                cube(4),
                sampled(6),
                sampled(7),
            ],
        });
        let source_layout = capable.then(|| {
            device.create_bind_group_layout(&gpu::BindGroupLayoutDescriptor {
                label: Some("resident transforms"),
                entries: &[binding(
                    0,
                    gpu::ShaderStages::VERTEX | gpu::ShaderStages::COMPUTE,
                    gpu::BufferBindingType::Storage { read_only: true },
                )],
            })
        });
        let texture_layout = device.create_bind_group_layout(&gpu::BindGroupLayoutDescriptor {
            label: Some("sRGB base and linear surface maps"),
            entries: &[
                sampled(4),
                sampled(9),
                sampled(7),
                sampled(8),
                sampled(11),
                sampled(13),
                sampled(14),
                sampled(15),
                sampled(16),
                sampled(17),
                binding(
                    10,
                    gpu::ShaderStages::FRAGMENT,
                    gpu::BufferBindingType::Uniform,
                ),
                gpu::BindGroupLayoutEntry {
                    binding: 5,
                    visibility: gpu::ShaderStages::FRAGMENT,
                    ty: gpu::BindingType::Sampler(gpu::SamplerBindingType::Filtering),
                    count: None,
                },
                gpu::BindGroupLayoutEntry {
                    binding: 12,
                    visibility: gpu::ShaderStages::FRAGMENT,
                    ty: gpu::BindingType::Sampler(gpu::SamplerBindingType::Filtering),
                    count: None,
                },
            ],
        });
        let sampler = device.create_sampler(&gpu::SamplerDescriptor {
            address_mode_u: gpu::AddressMode::Repeat,
            address_mode_v: gpu::AddressMode::Repeat,
            mag_filter: gpu::FilterMode::Linear,
            min_filter: gpu::FilterMode::Linear,
            mipmap_filter: gpu::MipmapFilterMode::Linear,
            ..Default::default()
        });
        let lighting = LightBuffer::new(device);
        let camera = device.create_buffer(&gpu::BufferDescriptor {
            label: Some("view"),
            size: size_of::<View>() as u64,
            usage: Usage::UNIFORM | Usage::COPY_DST,
            mapped_at_creation: false,
        });
        let depth = array(&shadow_map(device, 1, 1));
        let environment = crate::environment::Maps::new(device);
        let projected = Self::empty_projector(device);
        let view_group = view_bind(
            device,
            &view_layout,
            &camera,
            &lighting,
            &depth,
            &environment,
            &projected,
        );
        Self {
            masked,
            projected,
            view_group,
            view_layout,
            source_layout,
            shader,
            camera,
            previous_view: None,
            lighting,
            texture_layout,
            sampler,
            white: None,
            plain: device.create_buffer_init(&gpu::util::BufferInitDescriptor {
                label: Some("No surface maps"),
                contents: &[0; 108 * 4],
                usage: Usage::UNIFORM,
            }),
            pipeline: None,
            targets: None,
            sample_depth: false,
            shadow_clip: [Mat4::ZERO; 3],
            cascades: 0,
            depth,
            environment,
            fog: [0.; 8],
            shadow: None,
            host: HostView::default(),
        }
    }

    pub(super) fn set_lighting(
        &mut self,
        queue: &gpu::Queue,
        lights: &Lighting,
        materials: &[StandardMaterial],
    ) -> Result<usize, String> {
        self.lighting.sync(queue, lights, materials)
    }

    pub(super) fn texture(
        &mut self,
        device: &gpu::Device,
        queue: &gpu::Queue,
        image: Option<&Texture>,
        mipmaps: bool,
    ) -> Result<BaseMap, String> {
        if image.is_none()
            && let Some(group) = &self.white
        {
            return Ok(group.clone());
        }
        let (width, height, pixels) = image.map_or((1, 1, &[255u8; 4][..]), |t| {
            (t.width, t.height, t.rgba.as_slice())
        });
        let limit = device.limits().max_texture_dimension_2d;
        if width == 0
            || height == 0
            || width.max(height) > limit
            || u64::from(width) * u64::from(height) * 4 != pixels.len() as u64
        {
            return Err("Expected a nonempty RGBA8 texture within device limits".into());
        }
        // Shape maps opt into trilinear sampling. Other upload paths retain their
        // original memory budget. Odd dimensions stay on the single-level path.
        let chain = (mipmaps
            && width.is_power_of_two()
            && height.is_power_of_two()
            && width.max(height) > 1)
            .then(|| mip_chain(width as usize, height as usize, pixels));
        let view = device
            .create_texture_with_data(
                queue,
                &gpu::TextureDescriptor {
                    label: Some("Tide3D base color"),
                    size: gpu::Extent3d {
                        width,
                        height,
                        depth_or_array_layers: 1,
                    },
                    mip_level_count: if chain.is_some() {
                        1 + width.max(height).ilog2()
                    } else {
                        1
                    },
                    sample_count: 1,
                    dimension: gpu::TextureDimension::D2,
                    format: gpu::TextureFormat::Rgba8UnormSrgb,
                    usage: gpu::TextureUsages::TEXTURE_BINDING,
                    view_formats: &[gpu::TextureFormat::Rgba8Unorm],
                },
                gpu::util::TextureDataOrder::LayerMajor,
                chain.as_deref().unwrap_or(pixels),
            )
            .create_view(&Default::default());
        let group = self.map_group(device, &view, [None; 9], None, None);
        let base = BaseMap { view, group };
        if image.is_none() {
            self.white = Some(base.clone());
        }
        Ok(base)
    }

    pub(super) fn map_group(
        &self,
        device: &gpu::Device,
        base: &gpu::TextureView,
        maps: [Option<&gpu::TextureView>; 9],
        params: Option<&[f32; 108]>,
        sampler: Option<&gpu::Sampler>,
    ) -> gpu::BindGroup {
        let uniform = params.map(|values| {
            device.create_buffer_init(&gpu::util::BufferInitDescriptor {
                label: Some("Surface map transforms"),
                contents: bytemuck::cast_slice(values),
                usage: Usage::UNIFORM,
            })
        });
        // A linear DataTexture shared by map and emissiveMap must bypass
        // sRGB decoding before filtering. Reinterpret the existing allocation.
        let linear = params.filter(|p| p[46] != 0. && p[45] == 0.).map(|_| {
            base.texture().create_view(&gpu::TextureViewDescriptor {
                format: Some(gpu::TextureFormat::Rgba8Unorm),
                ..Default::default()
            })
        });
        let base = linear.as_ref().unwrap_or(base);
        // Inactive slots alias the base view. The shader skips their samples.
        let image = |binding, view| gpu::BindGroupEntry {
            binding,
            resource: gpu::BindingResource::TextureView(view),
        };
        device.create_bind_group(&gpu::BindGroupDescriptor {
            label: Some("Tide3D surface maps"),
            layout: &self.texture_layout,
            entries: &[
                image(4, base),
                gpu::BindGroupEntry {
                    binding: 5,
                    resource: gpu::BindingResource::Sampler(sampler.unwrap_or(&self.sampler)),
                },
                // Surface filtering must not change the reflection probe's LOD.
                gpu::BindGroupEntry {
                    binding: 12,
                    resource: gpu::BindingResource::Sampler(&self.sampler),
                },
                image(9, maps[0].unwrap_or(base)),
                image(7, maps[1].unwrap_or(base)),
                image(8, maps[2].unwrap_or(base)),
                image(11, maps[3].unwrap_or(base)),
                image(13, maps[4].unwrap_or(base)),
                image(14, maps[5].unwrap_or(base)),
                image(15, maps[6].unwrap_or(base)),
                image(16, maps[7].unwrap_or(base)),
                image(17, maps[8].unwrap_or(base)),
                gpu::BindGroupEntry {
                    binding: 10,
                    resource: uniform.as_ref().unwrap_or(&self.plain).as_entire_binding(),
                },
            ],
        })
    }

    pub(super) fn pipeline(
        &self,
        device: &gpu::Device,
        format: Option<gpu::TextureFormat>,
        indirect: bool,
    ) -> gpu::RenderPipeline {
        self.make_pipeline(
            device,
            format,
            if indirect {
                Mode::Indirect
            } else {
                Mode::Direct
            },
            DrawState::default(),
        )
    }
    pub(super) fn direct(&self) -> &gpu::RenderPipeline {
        &self.pipeline.as_ref().unwrap().direct
    }
    pub(super) fn terrain_pipeline(
        &self,
        device: &gpu::Device,
        format: gpu::TextureFormat,
    ) -> gpu::RenderPipeline {
        self.make_pipeline(device, Some(format), Mode::Terrain, DrawState::default())
    }
    fn make_pipeline(
        &self,
        device: &gpu::Device,
        format: Option<gpu::TextureFormat>,
        mode: Mode,
        state: DrawState,
    ) -> gpu::RenderPipeline {
        let indirect = matches!(mode, Mode::Indirect | Mode::Terrain);
        let shadow = matches!(mode, Mode::Shadow | Mode::ShadowCutout);
        let cutout = matches!(mode, Mode::ShadowCutout);
        // The depth attachment cannot also be bound as a sampled texture.
        // Both caster pipelines share the same camera and material table.
        let shadow_layout = shadow.then(|| {
            device.create_bind_group_layout(&gpu::BindGroupLayoutDescriptor {
                label: Some("shadow camera and material options"),
                entries: &[0, 5].map(|binding| gpu::BindGroupLayoutEntry {
                    binding,
                    visibility: gpu::ShaderStages::VERTEX,
                    ty: gpu::BindingType::Buffer {
                        ty: gpu::BufferBindingType::Uniform,
                        has_dynamic_offset: false,
                        min_binding_size: None,
                    },
                    count: None,
                }),
            })
        });
        let groups = [
            Some(shadow_layout.as_ref().unwrap_or(&self.view_layout)),
            if indirect {
                self.source_layout.as_ref()
            } else {
                None
            },
            Some(&self.texture_layout),
        ];
        let layout = device.create_pipeline_layout(&gpu::PipelineLayoutDescriptor {
            label: Some("indexed instances"),
            bind_group_layouts: if format.is_some() || cutout {
                &groups
            } else {
                &groups[..1]
            },
            ..Default::default()
        });
        let vertex = gpu::vertex_attr_array![0=>Float32x3,1=>Float32x3,7=>Float32x2];
        let direct =
            gpu::vertex_attr_array![2=>Float32x4,3=>Float32x4,4=>Float32x4,5=>Float32x4,6=>Uint32];
        let ids = gpu::vertex_attr_array![2=>Uint32];
        let buffers = [
            Some(gpu::VertexBufferLayout {
                array_stride: size_of::<Vertex>() as u64,
                step_mode: gpu::VertexStepMode::Vertex,
                attributes: &vertex,
            }),
            Some(gpu::VertexBufferLayout {
                array_stride: if indirect { 4 } else { STRIDE },
                step_mode: gpu::VertexStepMode::Instance,
                attributes: if indirect { &ids } else { &direct },
            }),
        ];
        let targets = [format.map(|format| gpu::ColorTargetState {
            format,
            blend: state.blend(),
            write_mask: gpu::ColorWrites::ALL,
        })];
        device.create_render_pipeline(&gpu::RenderPipelineDescriptor {
            label: Some("Tide3D studio"),
            layout: Some(&layout),
            vertex: gpu::VertexState {
                module: &self.shader,
                entry_point: Some(match mode {
                    Mode::Shadow => "cast_shadow",
                    Mode::ShadowCutout => "cast_cutout",
                    Mode::Terrain => "terrain_vertex",
                    Mode::Direct => "direct",
                    Mode::Indirect if self.masked => "from_masked_id",
                    Mode::Indirect => "from_id",
                }),
                compilation_options: Default::default(),
                buffers: if matches!(mode, Mode::Terrain) {
                    &buffers[..1]
                } else {
                    &buffers
                },
            },
            primitive: Default::default(),
            depth_stencil: Some(gpu::DepthStencilState {
                format: DEPTH,
                depth_write_enabled: Some(state.0 & 6 == 0),
                depth_compare: Some(state.compare()),
                stencil: Default::default(),
                bias: if shadow {
                    gpu::DepthBiasState {
                        constant: 2,
                        slope_scale: 1.6,
                        clamp: 0.,
                    }
                } else if state.0 & 32 != 0 {
                    gpu::DepthBiasState {
                        constant: -1,
                        slope_scale: -1.,
                        clamp: 0.,
                    }
                } else {
                    Default::default()
                },
            }),
            multisample: gpu::MultisampleState {
                count: if shadow { 1 } else { SAMPLES },
                ..Default::default()
            },
            fragment: (format.is_some() || cutout).then_some(gpu::FragmentState {
                module: &self.shader,
                entry_point: Some(if cutout { "shadow_cutout" } else { "studio" }),
                compilation_options: Default::default(),
                targets: if cutout { &[] } else { &targets },
            }),
            multiview_mask: None,
            cache: None,
        })
    }

    // Once requested keep the depth attachment sampleable across mode changes.
    pub(super) fn enable_depth_sampling(&mut self) {
        if !self.sample_depth {
            self.sample_depth = true;
            self.targets = None;
        }
    }

    pub(super) fn depth(&self) -> &gpu::TextureView {
        &self.targets.as_ref().unwrap().depth
    }

    pub(super) fn set_view(&mut self, frame: &crate::Frame<'_>, app: &App) -> Result<(), String> {
        self.host = HostView::default();
        self.fog = crate::Fog::pack(app.fog)?;
        if self
            .environment
            .update(frame.device, frame.queue, app.environment.as_ref())?
        {
            self.rebind(frame.device);
        }
        self.shadow_clip = [Mat4::ZERO; 3];
        self.cascades = 0;
        if app.shadows && app.lighting.sun.intensity > 0. {
            let r = app.shadow_radius;
            if !r.is_finite() || r <= 0. {
                return Err("Expected a positive finite shadow radius".into());
            }
            let dir = app
                .lighting
                .sun
                .direction
                .try_normalize()
                .ok_or("Expected a nonzero sun direction")?;
            let up = if dir.y.abs() > 0.99 { Vec3::Z } else { Vec3::Y };
            if !(1..=3).contains(&app.shadow_cascades) {
                return Err("Expected one to three shadow cascades".into());
            }
            self.cascades = app.shadow_cascades;
            let eye = Mat4::look_to_rh(app.camera.target + dir * (2. * r), -dir, up);
            for i in 0..self.cascades {
                let size = r / (1 << (self.cascades - 1 - i)) as f32;
                let clip = Mat4::orthographic_rh(-size, size, -size, size, 0.01 * r, 4. * r) * eye;
                if !clip.is_finite() {
                    return Err("Invalid shadow projection".into());
                }
                self.shadow_clip[i as usize] = clip;
            }
        }
        Ok(())
    }
    fn empty_projector(device: &gpu::Device) -> gpu::TextureView {
        device
            .create_texture(&gpu::TextureDescriptor {
                label: Some("No spot projection"),
                size: gpu::Extent3d {
                    width: 1,
                    height: 1,
                    depth_or_array_layers: 1,
                },
                mip_level_count: 1,
                sample_count: 1,
                dimension: gpu::TextureDimension::D2,
                format: gpu::TextureFormat::Rgba8Unorm,
                usage: gpu::TextureUsages::TEXTURE_BINDING,
                view_formats: &[],
            })
            .create_view(&Default::default())
    }

    pub(super) fn clear_projector(&mut self, device: &gpu::Device) {
        self.set_projector(device, Self::empty_projector(device));
    }

    pub(super) fn clear_environment(&mut self, device: &gpu::Device) {
        self.environment = crate::environment::Maps::new(device);
        self.rebind(device);
    }

    pub(super) fn clear_view(&mut self, device: &gpu::Device) {
        self.previous_view = None;
        self.targets = None;
        self.shadow = None;
        self.depth = array(&shadow_map(device, 1, 1));
        self.environment = crate::environment::Maps::new(device);
        self.clear_projector(device);
    }

    pub(super) fn set_projector(&mut self, device: &gpu::Device, image: gpu::TextureView) {
        self.projected = image;
        self.rebind(device);
    }
    pub(super) fn set_host_view(&mut self, mut host: HostView) {
        if host.projector[0] > 0. {
            self.shadow_clip[0] = host.shadow;
        }
        if host.side > 0 && host.casters != [0; 8] && host.receivers != [0; 8] {
            self.shadow_clip[0] = host.shadow;
            self.cascades = 1;
        } else {
            host.sky[3] = host.sky[3].min(1.);
        }
        let [r, g, b, density] = host.fog_exp2;
        if density > 0. {
            self.fog = [r, g, b, 0., 0., density, 0., 0.];
        }
        // Reuse the spare two words after linear and exponential fog.
        if let Some(exposure) = host.exposure {
            self.fog[6] = if host.neutral { 2. } else { 1. };
            self.fog[7] = exposure;
        }
        self.host = host;
    }

    fn rebind(&mut self, device: &gpu::Device) {
        self.view_group = view_bind(
            device,
            &self.view_layout,
            &self.camera,
            &self.lighting,
            &self.depth,
            &self.environment,
            &self.projected,
        );
    }
    pub(super) fn shadows_active(&self) -> bool {
        self.cascades > 0
    }

    fn prepare_shadow(&mut self, device: &gpu::Device, queue: &gpu::Queue) {
        // Keep the number of depth texels at or below the single-map budget.
        let side = match (self.host.side, self.cascades) {
            (0, 1) => 2048,
            (0, _) => 1024,
            (side, _) => side,
        }
        .min(device.limits().max_texture_dimension_2d);
        if self
            .shadow
            .as_ref()
            .is_none_or(|s| s.side != side || s.layers.len() != self.cascades as usize)
        {
            let texture = shadow_map(device, side, self.cascades);
            self.depth = array(&texture);
            self.rebind(device);
            let pipeline = self.make_pipeline(device, None, Mode::Shadow, DrawState::default());
            let layers = (0..self.cascades)
                .map(|index| {
                    let camera = device.create_buffer(&gpu::BufferDescriptor {
                        label: Some("cascade matrix"),
                        size: 64,
                        usage: Usage::UNIFORM | Usage::COPY_DST,
                        mapped_at_creation: false,
                    });
                    let group = device.create_bind_group(&gpu::BindGroupDescriptor {
                        label: Some("shadow camera"),
                        layout: &pipeline.get_bind_group_layout(0),
                        entries: &[
                            gpu::BindGroupEntry {
                                binding: 0,
                                resource: self.camera.as_entire_binding(),
                            },
                            gpu::BindGroupEntry {
                                binding: 5,
                                resource: camera.as_entire_binding(),
                            },
                        ],
                    });
                    let depth = texture.create_view(&gpu::TextureViewDescriptor {
                        dimension: Some(gpu::TextureViewDimension::D2),
                        base_array_layer: index,
                        array_layer_count: Some(1),
                        ..Default::default()
                    });
                    Layer {
                        depth,
                        camera,
                        group,
                    }
                })
                .collect();
            self.shadow = Some(Shadow {
                pipeline,
                cutout: None,
                layers,
                side,
            });
        }
        if self.shadow.as_ref().unwrap().cutout.is_none()
            && self
                .host
                .options
                .iter()
                .flatten()
                .any(|&bits| bits & 4 != 0 && bits & 0xff0000 != 0)
        {
            let cutout = self.make_pipeline(device, None, Mode::ShadowCutout, DrawState::default());
            self.shadow.as_mut().unwrap().cutout = Some(cutout);
        }
        for (layer, clip) in self
            .shadow
            .as_ref()
            .unwrap()
            .layers
            .iter()
            .zip(&self.shadow_clip)
        {
            queue.write_buffer(
                &layer.camera,
                0,
                bytemuck::cast_slice(&clip.to_cols_array()),
            );
        }
    }

    pub(super) fn shadows(
        &self,
        encoder: &mut gpu::CommandEncoder,
        batches: &[super::Batch],
        terrain: Option<&super::terrain::Surface>,
        graph: &mut super::FrameGraph,
    ) {
        let shadow = self.shadow.as_ref().unwrap();
        for layer in &shadow.layers {
            graph.shadow_maps += 1;
            let mut pass = encoder.begin_render_pass(&gpu::RenderPassDescriptor {
                label: Some("directional shadows"),
                color_attachments: &[],
                depth_stencil_attachment: Some(gpu::RenderPassDepthStencilAttachment {
                    view: &layer.depth,
                    depth_ops: Some(gpu::Operations {
                        load: gpu::LoadOp::Clear(1.),
                        store: gpu::StoreOp::Store,
                    }),
                    stencil_ops: None,
                }),
                ..Default::default()
            });
            pass.set_pipeline(&shadow.pipeline);
            pass.set_bind_group(0, &layer.group, &[]);
            // Offscreen objects can cast visible shadows. Don't use eye visibility here.
            let mut masked = false;
            for b in batches.iter().filter(|b| b.count() > 0) {
                if self.host.side > 0 {
                    let slot = usize::from(b.material_slot());
                    if self.host.casters[slot / 32] & (1 << (slot % 32)) == 0 {
                        continue;
                    }
                    let cutout = self.host.options[slot / 32][slot % 32] & 0xff0000 != 0;
                    if masked != cutout {
                        pass.set_pipeline(if cutout {
                            shadow.cutout.as_ref().unwrap()
                        } else {
                            &shadow.pipeline
                        });
                        masked = cutout;
                    }
                    if masked {
                        pass.set_bind_group(2, b.maps(), &[]);
                    }
                }
                b.meshes[0].bind(&mut pass);
                pass.set_vertex_buffer(1, b.data.as_ref().unwrap().source.slice(..));
                pass.draw_indexed(0..b.meshes[0].count, 0, 0..b.count() as u32);
                graph.shadow_draws += 1;
            }
            if let Some(tiles) = terrain {
                if masked {
                    pass.set_pipeline(&shadow.pipeline);
                }
                tiles.draw_resident(&mut pass);
                graph.shadow_draws += tiles.stats.cells;
            }
        }
    }

    pub(super) fn prepare(
        &mut self,
        device: &gpu::Device,
        queue: &gpu::Queue,
        format: gpu::TextureFormat,
        size: (u32, u32),
        (clip, eye): (Mat4, Vec3),
        lod: f32,
    ) -> usize {
        if self.shadows_active() {
            self.prepare_shadow(device, queue);
        }
        if self.pipeline.as_ref().is_none_or(|p| p.format != format) {
            self.pipeline = Some(Pipeline {
                format,
                variants: Default::default(),
                direct: self.pipeline(device, Some(format), false),
                indirect: self
                    .source_layout
                    .as_ref()
                    .map(|_| self.pipeline(device, Some(format), true)),
            });
            self.targets = None;
        }
        if self.targets.as_ref().is_none_or(|t| t.size != size) {
            let attachment = |format| {
                device
                    .create_texture(&gpu::TextureDescriptor {
                        label: Some("indexed MSAA"),
                        size: gpu::Extent3d {
                            width: size.0,
                            height: size.1,
                            depth_or_array_layers: 1,
                        },
                        mip_level_count: 1,
                        sample_count: SAMPLES,
                        dimension: gpu::TextureDimension::D2,
                        format,
                        usage: gpu::TextureUsages::RENDER_ATTACHMENT
                            | if self.sample_depth && format == DEPTH {
                                gpu::TextureUsages::TEXTURE_BINDING
                            } else {
                                gpu::TextureUsages::empty()
                            },
                        view_formats: &[],
                    })
                    .create_view(&Default::default())
            };
            self.targets = Some(Targets {
                size,
                color: attachment(format),
                depth: attachment(DEPTH),
            });
        }
        let camera = View {
            clip: clip.to_cols_array(),
            eye: eye.extend(1.).to_array(),
            shadow_clip: self.shadow_clip.map(|m| m.to_cols_array()),
            environment: self.environment.params,
            fog: self.fog,
            sky: self.host.sky,
            ground: self.host.ground,
            ortho: self.host.ortho,
            projector: self.host.projector,
            receivers: self.host.receivers,
            vertex_colors: self.host.vertex_colors,
            options: self.host.options,
            settings: [
                size.0 as f32,
                size.1 as f32,
                lod,
                if format == super::post::HDR || self.host.linear_target {
                    2.
                } else if format.is_srgb() {
                    1.
                } else {
                    0.
                },
            ],
        };
        // Compare the final uniform, including per-pass settings, fog and
        // shadow projections. Each Raster owns its own persistent GPU buffer.
        // A camera-only move leaves the much larger surface table intact.
        let bytes = bytemuck::bytes_of(&camera);
        let Some(previous) = self.previous_view.as_deref_mut() else {
            queue.write_buffer(&self.camera, 0, bytes);
            self.previous_view = Some(Box::new(camera));
            return bytes.len();
        };
        let old = bytemuck::bytes_of_mut(previous);
        const CAMERA: usize = std::mem::offset_of!(View, shadow_clip);
        let len = if old[CAMERA..] != bytes[CAMERA..] {
            bytes.len()
        } else if old[..CAMERA] != bytes[..CAMERA] {
            CAMERA
        } else {
            return 0;
        };
        queue.write_buffer(&self.camera, 0, &bytes[..len]);
        old[..len].copy_from_slice(&bytes[..len]);
        len
    }

    pub(super) fn state(&self, slot: u8) -> DrawState {
        let i = usize::from(slot);
        DrawState::from_options(
            self.host.options[i / 32][i % 32],
            self.host.less_equal_depth,
        )
    }

    pub(super) fn prepare_variants(&mut self, device: &gpu::Device, indirect: bool) {
        if self.host.sky[3] == 0. {
            return;
        }
        for &options in self.host.options.iter().flatten() {
            let state = DrawState::from_options(options, self.host.less_equal_depth);
            let key = (state, indirect);
            let p = self.pipeline.as_ref().unwrap();
            if state == DrawState::default() || p.variants.contains_key(&key) {
                continue;
            }
            let mode = if indirect {
                Mode::Indirect
            } else {
                Mode::Direct
            };
            let variant = self.make_pipeline(device, Some(p.format), mode, state);
            self.pipeline
                .as_mut()
                .unwrap()
                .variants
                .insert(key, variant);
        }
    }

    pub(super) fn variant(&self, state: DrawState, indirect: bool) -> &gpu::RenderPipeline {
        let p = self.pipeline.as_ref().unwrap();
        if state != DrawState::default() {
            &p.variants[&(state, indirect)]
        } else if indirect {
            p.indirect.as_ref().unwrap()
        } else {
            &p.direct
        }
    }

    pub(super) fn begin<'a>(
        &self,
        encoder: &'a mut gpu::CommandEncoder,
        target: &gpu::TextureView,
        background: u32,
        indirect: bool,
    ) -> gpu::RenderPass<'a> {
        let p = self.pipeline.as_ref().unwrap();
        let t = self.targets.as_ref().unwrap();
        let channel = |shift: u32| {
            let x = ((background >> shift) & 255) as f64 / 255.;
            if !p.format.is_srgb() && p.format != super::post::HDR && !self.host.linear_target {
                x
            } else if x <= 0.04045 {
                x / 12.92
            } else {
                ((x + 0.055) / 1.055).powf(2.4)
            }
        };
        let clear = gpu::Color {
            r: channel(16),
            g: channel(8),
            b: channel(0),
            a: 1.,
        };
        let mut pass = encoder.begin_render_pass(&gpu::RenderPassDescriptor {
            label: Some("Tide3D indexed scene"),
            color_attachments: &[Some(gpu::RenderPassColorAttachment {
                view: &t.color,
                resolve_target: Some(target),
                depth_slice: None,
                ops: gpu::Operations {
                    load: gpu::LoadOp::Clear(clear),
                    store: gpu::StoreOp::Discard,
                },
            })],
            depth_stencil_attachment: Some(gpu::RenderPassDepthStencilAttachment {
                view: &t.depth,
                depth_ops: Some(gpu::Operations {
                    load: gpu::LoadOp::Clear(1.),
                    store: gpu::StoreOp::Discard,
                }),
                stencil_ops: None,
            }),
            ..Default::default()
        });
        pass.set_pipeline(self.variant(DrawState::default(), indirect));
        pass.set_bind_group(0, &self.view_group, &[]);
        pass
    }
}

// Downsample in linear light. The shader uses opaque RGB. Layout follows
// wgpu's LayerMajor order with tightly packed mip levels.
fn mip_chain(mut width: usize, mut height: usize, rgba: &[u8]) -> Vec<u8> {
    let linear = std::array::from_fn::<_, 256, _>(|i| {
        let s = i as f32 / 255.;
        if s <= 0.04045 {
            s / 12.92
        } else {
            ((s + 0.055) / 1.055).powf(2.4)
        }
    });
    let mut data = rgba.to_vec();
    let mut start = 0;
    while width > 1 || height > 1 {
        let (w, h) = ((width / 2).max(1), (height / 2).max(1));
        let next = data.len();
        for y in 0..h {
            for x in 0..w {
                let a = start + 4 * (2 * y * width + 2 * x);
                let b = a + 4 * usize::from(width > 1);
                let dy = 4 * width * usize::from(height > 1);
                for c in 0..3 {
                    let v = [a, b, a + dy, b + dy]
                        .map(|i| linear[data[i + c] as usize])
                        .iter()
                        .sum::<f32>()
                        * 0.25;
                    let s = if v <= 0.0031308 {
                        12.92 * v
                    } else {
                        1.055 * v.powf(1. / 2.4) - 0.055
                    };
                    data.push((255. * s).round() as u8);
                }
                data.push(255);
            }
        }
        (start, width, height) = (next, w, h);
    }
    data
}

#[test]
fn mips_average_linear_light_and_include_thin_levels() {
    let row = [0, 0, 0, 255, 255, 255, 255, 255];
    let result = mip_chain(4, 2, &row.repeat(4));
    assert_eq!(result.len(), (8 + 2 + 1) * 4);
    assert_eq!(result[32..], [188, 188, 188, 255].repeat(3));
    assert_eq!(mip_chain(1, 2, &row)[8..], [188, 188, 188, 255]);
}

#[test]
fn three_coplanar_materials_pass_without_changing_native_depth() {
    use gpu::CompareFunction as C;
    let native = DrawState::from_options(0, false);
    let three = DrawState::from_options(0, true);
    assert_ne!(native, three);
    assert_eq!(native.compare(), C::Less);
    assert_eq!(three.compare(), C::LessEqual);
    assert_eq!(DrawState::from_options(128, true).compare(), C::Always);
}
