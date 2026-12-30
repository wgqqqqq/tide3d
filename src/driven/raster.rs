use super::{STRIDE, Usage, gpu};
use crate::{
    App, Mat4, Texture, Vec3, Vertex,
    lighting::{LightBuffer, Lighting, StandardMaterial},
};
use gpu::util::DeviceExt;

mod origin;

use super::SAMPLES;
const DEPTH: gpu::TextureFormat = gpu::TextureFormat::Depth32Float;
const MAX_SHADOW_LAYERS: usize = 12;
const SHADOW_SLOTS: usize = 1 + crate::lighting::MAX_POINT_LIGHTS;

// DynamicLighting has no shadow matrices or spotlight cones. Two vec4s
// per point keep the whole view below the WebGPU uniform binding limit.
#[repr(C)]
#[derive(Clone, Copy, bytemuck::Pod, bytemuck::Zeroable)]
pub(crate) struct DynamicPoints {
    count: [u32; 4],
    data: [[[f32; 4]; 2]; 64],
}
impl Default for DynamicPoints {
    fn default() -> Self {
        bytemuck::Zeroable::zeroed()
    }
}

#[repr(C)]
#[derive(Clone, Copy, bytemuck::Pod, bytemuck::Zeroable)]
struct View {
    clip: [f32; 16],
    eye: [f32; 4],
    // Physical width, height, LOD threshold and camera output mode.
    settings: [f32; 4],
    shadow_clip: [[f32; 16]; MAX_SHADOW_LAYERS],
    shadow_params: [[[f32; 4]; 2]; SHADOW_SLOTS],
    projector_clip: [f32; 16],
    environment: [f32; 4],
    fog: [f32; 8],
    sky: [f32; 4],
    ground: [f32; 4],
    ortho: [f32; 4],
    projector: [f32; 4],
    receivers: [u32; 8],
    vertex_colors: [u32; 8],
    options: [[u32; 32]; 8],
    material_view: [[u32; 32]; 8],
    clipping: [[f32; 4]; 32],
    hemisphere: [[f32; 4]; 3],
    point_decay: [[f32; 4]; 2],
    dynamic_points: DynamicPoints,
    node_program: [[f32; 4]; 128],
    coverage: [u32; 32],
    atmosphere: [[f32; 4]; 7],
}

/// One output contract per camera draw. The bridge translates wire tags,
/// while only the rasterizer chooses the format-dependent shader mode.
#[derive(Debug, Default, Clone, Copy, Eq, PartialEq)]
pub(crate) enum CameraOutput {
    #[default]
    Display,
    Linear,
    ColorDepth,
    NormalMaterial,
    ReflectanceDepth,
}

impl CameraOutput {
    pub(crate) fn writes_depth_alpha(self) -> bool {
        matches!(self, Self::ColorDepth | Self::ReflectanceDepth)
    }

    fn shader_mode(self, format: gpu::TextureFormat) -> f32 {
        match self {
            Self::ReflectanceDepth => 5.,
            Self::NormalMaterial => 4.,
            Self::ColorDepth => 3.,
            Self::Linear => 2.,
            Self::Display if format == super::post::HDR => 2.,
            Self::Display if format.is_srgb() => 1.,
            Self::Display => 0.,
        }
    }
}

/// A sorted batch owns its depth and optional back/front winding. Keep
/// these per view, independent of shared geometry and material residency.
#[derive(Default)]
pub(crate) struct TransparentBatch {
    pub order: [f64; 3], // Group.renderOrder, object.renderOrder, object.id
    pub depth: Option<f64>,
    pub winding: i8, // zero for a single draw, otherwise +1 or -1
}

/// Host batches use one material per draw. Bitsets hold one flag per palette
/// entry so sharing a material never forces two objects to share shadow flags.
#[derive(Default)]
pub(crate) struct HostView {
    pub transparent: std::collections::HashMap<u32, TransparentBatch>,
    pub transmission_scale: Option<f32>,
    pub interleave_transmission: bool,
    pub less_equal_depth: bool,
    pub exposure: Option<f32>,
    /// 0 disabled, 1 ACES, 2 Neutral, 3 Linear, 4 Reinhard.
    pub tone_curve: u8,
    pub output: CameraOutput,
    pub single_sample: bool,
    pub bottom_origin: bool,
    pub depth_only_layer: bool,
    pub node_program: Vec<[f32; 4]>,
    pub node_masks: [u32; 8],
    // Four bits per material: alpha-to-coverage, circle, circle UV tint
    // (or linear node fog on triangles), line list.
    pub coverage: [u32; 32],
    pub atmosphere: [[f32; 4]; 7],
    pub fog_exp2: [f32; 4], // linear RGB, density
    pub sky: [f32; 4],
    pub ground: [f32; 4],
    pub ortho: [f32; 4],
    pub projector: [f32; 4],
    pub receivers: [u32; 8],
    pub vertex_colors: [u32; 8],
    pub options: [[u32; 32]; 8],
    pub material_view: [[u32; 32]; 8],
    pub clipping: [[f32; 4]; 32],
    pub hemisphere: [[f32; 4]; 3],
    pub point_decay: [[f32; 4]; 2],
    pub dynamic_points: DynamicPoints,
    pub casters: [u32; 8],
    pub shadow: Mat4,
    pub side: u32,
    pub shadow_params: [[[f32; 4]; 2]; SHADOW_SLOTS],
    pub layers: Vec<(Mat4, u32)>,
}

impl HostView {
    fn shadow_variant(&self, slot: usize) -> usize {
        let bits = self.options[slot / 32][slot % 32];
        let masked = bits & 0xff0000 != 0
            || self.material_view[slot / 32][slot % 32] & 8 != 0
            || self.node_masks[slot / 32] & (1 << (slot % 32)) != 0;
        // PCF in r188 renders the opposite face of a single-sided caster.
        // A front-facing receiver can otherwise shadow itself on oblique taps.
        let side = if bits & 16 != 0 {
            1
        } else if bits & 2 != 0 {
            2
        } else {
            0
        };
        side + 3 * usize::from(masked)
    }
    pub fn add_dynamic_point(
        &mut self,
        position_range: [f32; 4],
        radiance_decay: [f32; 4],
    ) -> Result<(), String> {
        let points = &mut self.dynamic_points;
        let dest = points
            .data
            .get_mut(points.count[0] as usize)
            .ok_or("DynamicLighting supports at most 64 unshadowed point lights")?;
        *dest = [position_range, radiance_decay];
        points.count[0] += 1;
        Ok(())
    }

    // Slot zero is the sun. Remaining slots follow the light buffer, not
    // traversal order. Six adjacent layers form one point light cubemap.
    pub fn add_shadow(
        &mut self,
        slot: usize,
        side: f32,
        [bias, normal, strength, radius]: [f32; 4],
        matrices: &[Mat4],
    ) -> Result<(), String> {
        if self.layers.len() + matrices.len() > MAX_SHADOW_LAYERS {
            return Err(format!(
                "Expected at most {MAX_SHADOW_LAYERS} shadow layers"
            ));
        }
        if slot >= SHADOW_SLOTS
            || self.shadow_params[slot][0][0] != 0.
            || !(1. ..=2048.).contains(&side)
            || side.fract() != 0.
            || !(0. ..=1.).contains(&strength)
            || radius < 0.
            || matrices.iter().any(|m| !m.is_finite())
        {
            return Err("Invalid shadow parameters or duplicate light slot".into());
        }
        self.shadow_params[slot] = [
            [self.layers.len() as f32 + 1., side, bias, normal],
            [strength, radius, matrices.len() as f32, 0.],
        ];
        self.side = self.side.max(side as u32);
        self.layers
            .extend(matrices.iter().map(|&m| (m, side as u32)));
        Ok(())
    }
}

/// Fixed pipeline state plus the presence of a material program. Animating
/// uniforms, opacity, alphaTest or changing textures never adds a variant.
#[derive(Default, Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(super) struct DrawState(u16);
impl DrawState {
    const NODE_MATERIAL: u16 = 1 << 11;
    const INDIRECT_ONLY: u16 = 1 << 13;

    fn with_surface(mut self, info: u32) -> Self {
        // Only mode zero uses the high byte as node count/output-stage bit.
        // Basic reflection and refraction encode a UNORM ratio there.
        if info & 3 == 0 && info >> 24 != 0 {
            self.0 |= Self::NODE_MATERIAL;
        }
        self
    }

    fn from_options(options: u32, less_equal_depth: bool) -> Self {
        let mut state = ((options >> 5) & 7) as u16;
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
        if options & 2 != 0 {
            state |= 64; // back faces only
        } else if options & 16 != 0 {
            state |= 128; // front faces only
        }
        Self(state)
    }
    pub(super) fn blended(self) -> bool {
        self.0 & 1 != 0
    }
    pub(super) fn face(self, winding: i8, back: bool) -> Self {
        Self((self.0 & !192) | if back == (winding > 0) { 64 } else { 128 })
    }
    pub(super) fn front(self, winding: i8) -> Self {
        if winding == 0 {
            self
        } else {
            self.face(winding, false)
        }
    }
    fn blend(self) -> Option<gpu::BlendState> {
        self.blended().then(|| {
            let mut blend = gpu::BlendState::ALPHA_BLENDING;
            if self.0 & 8 != 0 {
                blend.color.dst_factor = gpu::BlendFactor::One;
                blend.alpha.dst_factor = gpu::BlendFactor::One;
                if self.0 & 1024 != 0 {
                    // A depth-cleared camera layer stores the fraction by
                    // which to attenuate the previous camera. Additive RGB
                    // leaves the destination intact, so preserve this alpha.
                    blend.alpha.src_factor = gpu::BlendFactor::Zero;
                }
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

#[derive(Clone, Copy, Hash, PartialEq, Eq, Debug)]
enum Capture {
    Radiance,
    ColorAndRadiance,
}

impl Capture {
    fn select(
        view: &HostView,
        scratch: bool,
        full_size: bool,
        format: gpu::TextureFormat,
        limits: &gpu::Limits,
    ) -> Self {
        // Layer accumulation needs its own evolving depth. Node fog precedes
        // the output program for display but must be absent from radiance.
        // Keep those evaluations separate, as well as auxiliary camera data.
        if scratch
            || !full_size
            || !matches!(view.output, CameraOutput::Display | CameraOutput::Linear)
            || view.coverage.iter().any(|v| v & 0x4444_4444 != 0)
            || limits.max_color_attachments < 2
        {
            return Self::Radiance;
        }
        let hdr = super::post::HDR;
        let Some(bytes) = format.target_pixel_byte_cost() else {
            return Self::Radiance;
        };
        let stride = bytes.next_multiple_of(hdr.target_component_alignment().unwrap())
            + hdr.target_pixel_byte_cost().unwrap();
        if stride > limits.max_color_attachment_bytes_per_sample {
            Self::Radiance
        } else {
            Self::ColorAndRadiance
        }
    }
}

enum Mode {
    Capture(bool, Capture),
    Direct,
    Indirect,
    Shadow,
    ShadowCutout,
    Terrain,
}

struct Pipeline {
    bottom_origin: bool,
    format: gpu::TextureFormat,
    samples: u32,
    direct: gpu::RenderPipeline,
    indirect: Option<gpu::RenderPipeline>,
    variants: std::collections::HashMap<(DrawState, bool), gpu::RenderPipeline>,
}

struct Targets<C = gpu::TextureView> {
    size: (u32, u32),
    color: C,
    depth: gpu::TextureView,
}

// One HDR image for a single front-facing batch. A second target is
// reused for every successive glass surface (never sampled while bound).
struct Transmission {
    capture: Capture,
    scene: Targets<super::post::TransmissionMips>,
    scratch: Option<(super::post::TransmissionMips, gpu::BindGroup)>,
    bindings: gpu::BindGroup,
    // Preserve per-sample HDR and depth while successive passes resolve
    // to alternate images. Never bind a resolved image for both uses.
    multisample: Option<gpu::TextureView>,
}

#[derive(Clone, Copy)]
pub(super) struct ColorStep {
    pub first: bool,
    pub last: bool,
    pub scratch: bool,
}
#[derive(Clone)]
pub(super) struct BaseMap {
    pub view: gpu::TextureView,
    pub group: gpu::BindGroup,
    pub sampler: Option<gpu::Sampler>,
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
    targets: Option<Targets<Option<gpu::TextureView>>>,
    origin: Option<origin::Flip>,
    transmission: Option<Transmission>,
    transmission_filter: Option<gpu::RenderPipeline>,
    capture_pipelines: std::collections::HashMap<(DrawState, bool, Capture), gpu::RenderPipeline>,
    sample_depth: bool,
    shadow_clip: [Mat4; MAX_SHADOW_LAYERS],
    layer_count: u32,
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
    variants: [Option<gpu::RenderPipeline>; 6],
    layers: Vec<Layer>,
}
struct Layer {
    depth: gpu::TextureView,
    camera: gpu::Buffer,
    group: gpu::BindGroup,
    clip: Option<Mat4>,
}
fn shadow_map(device: &gpu::Device, side: u32, layers: u32) -> gpu::Texture {
    device.create_texture(&gpu::TextureDescriptor {
        label: Some("shadow depth array"),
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
    [projected, source]: [&gpu::TextureView; 2],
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
                binding: 10,
                resource: gpu::BindingResource::Sampler(&device.create_sampler(
                    &gpu::SamplerDescriptor {
                        label: Some("shadow PCF"),
                        min_filter: gpu::FilterMode::Linear,
                        mag_filter: gpu::FilterMode::Linear,
                        compare: Some(gpu::CompareFunction::LessEqual),
                        ..Default::default()
                    },
                )),
            },
            gpu::BindGroupEntry {
                binding: 3,
                resource: gpu::BindingResource::TextureView(env.source()),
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
                resource: gpu::BindingResource::TextureView(source),
            },
            // Keep the linear sky resident when the refraction pass rebinds
            // slot 7 to a captured scene. Both views can share one texture.
            gpu::BindGroupEntry {
                binding: 8,
                resource: gpu::BindingResource::TextureView(&env.transmission),
            },
        ],
    })
}
impl Raster {
    pub(super) fn new(device: &gpu::Device, capable: bool, masked: bool) -> Self {
        let mut wgsl = concat!(
            include_str!("../atmosphere.wgsl"),
            "\n",
            include_str!("shading.wgsl")
        )
        .to_owned();
        wgsl.push_str(include_str!("physical.wgsl"));
        wgsl.push_str(include_str!("nodes.wgsl"));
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
                gpu::BindGroupLayoutEntry {
                    binding: 10,
                    visibility: gpu::ShaderStages::FRAGMENT,
                    ty: gpu::BindingType::Sampler(gpu::SamplerBindingType::Comparison),
                    count: None,
                },
                cube(3),
                cube(4),
                sampled(6),
                sampled(7),
                sampled(8),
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
        let filtering = |binding| gpu::BindGroupLayoutEntry {
            binding,
            visibility: gpu::ShaderStages::FRAGMENT,
            ty: gpu::BindingType::Sampler(gpu::SamplerBindingType::Filtering),
            count: None,
        };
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
                filtering(5),
                filtering(12),
                filtering(18),
                filtering(19),
                filtering(20),
                filtering(21),
                filtering(22),
                filtering(23),
                filtering(24),
                filtering(25),
                filtering(26),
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
            [&projected, &environment.transmission],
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
                contents: &[0; 120 * 4],
                usage: Usage::UNIFORM,
            }),
            pipeline: None,
            targets: None,
            origin: None,
            transmission: None,
            transmission_filter: None,
            capture_pipelines: Default::default(),
            sample_depth: false,
            shadow_clip: [Mat4::ZERO; MAX_SHADOW_LAYERS],
            layer_count: 0,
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
        let base = BaseMap {
            view,
            group,
            sampler: None,
        };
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
        params: Option<&[f32; 120]>,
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
        let linear = params
            .filter(|p| sampler.is_none() && p[46] != 0. && p[45] == 0.)
            .map(|_| {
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
        // UV transforms retain the three address modes in the low bits.
        // Samplers are bound independently, even when two slots alias a view.
        let samplers = [12, 20, 28, 36, 48, 60, 68, 76, 84].map(|offset| {
            let values = params?;
            let mut packed = values[offset + 3] as u32;
            let wrap_t = values[offset + 7].abs() as u32;
            // The public Rust layout predates the per-filter bits. Keep
            // its nearest flags for emission and alpha on unextended rows.
            if matches!(packed, 1..=3)
                && ((offset == 36 && values[44] != 0.) || (offset == 84 && values[105] != 0.))
            {
                packed |= 4 | 8;
            }
            if packed == 0 || (packed == 2 && wrap_t == 2) {
                return None;
            }
            let address = |mode| match mode {
                2 => gpu::AddressMode::Repeat,
                3 => gpu::AddressMode::MirrorRepeat,
                _ => gpu::AddressMode::ClampToEdge,
            };
            let filter = |bit: u32| {
                if packed & bit != 0 {
                    gpu::FilterMode::Nearest
                } else {
                    gpu::FilterMode::Linear
                }
            };
            Some(device.create_sampler(&gpu::SamplerDescriptor {
                address_mode_u: address(packed & 3),
                address_mode_v: address(wrap_t),
                mag_filter: filter(4),
                min_filter: filter(8),
                mipmap_filter: if packed & 16 != 0 {
                    gpu::MipmapFilterMode::Nearest
                } else {
                    gpu::MipmapFilterMode::Linear
                },
                anisotropy_clamp: if packed & 28 == 0 {
                    1 + ((packed >> 5) & 15) as u16
                } else {
                    1
                },
                ..Default::default()
            }))
        });
        let slot = |i: usize| gpu::BindGroupEntry {
            binding: 18 + i as u32,
            resource: gpu::BindingResource::Sampler(samplers[i].as_ref().unwrap_or(&self.sampler)),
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
                slot(0),
                slot(1),
                slot(2),
                slot(3),
                slot(4),
                slot(5),
                slot(6),
                slot(7),
                slot(8),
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
        let dual = matches!(mode, Mode::Capture(_, Capture::ColorAndRadiance));
        let indirect = matches!(
            mode,
            Mode::Indirect | Mode::Terrain | Mode::Capture(true, _)
        );
        let shadow = matches!(mode, Mode::Shadow | Mode::ShadowCutout);
        let cutout = matches!(mode, Mode::ShadowCutout);
        let flip_y = self.host.bottom_origin && format.is_some();
        let options = gpu::PipelineCompilationOptions {
            constants: &[
                ("bottom_origin", u8::from(flip_y) as f64),
                (
                    "node_material",
                    u8::from(state.0 & DrawState::NODE_MATERIAL != 0) as f64,
                ),
                (
                    "indirect_only",
                    u8::from(state.0 & DrawState::INDIRECT_ONLY != 0) as f64,
                ),
            ],
            ..Default::default()
        };
        // The depth attachment cannot also be bound as a sampled texture.
        // Both caster pipelines share the same camera and material table.
        let shadow_layout = shadow.then(|| {
            device.create_bind_group_layout(&gpu::BindGroupLayoutDescriptor {
                label: Some("shadow camera and material options"),
                entries: &[0, 5].map(|binding| gpu::BindGroupLayoutEntry {
                    binding,
                    visibility: gpu::ShaderStages::VERTEX_FRAGMENT,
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
        let targets = [
            format.map(|format| gpu::ColorTargetState {
                format,
                blend: state.blend(),
                write_mask: gpu::ColorWrites::ALL,
            }),
            Some(gpu::ColorTargetState::from(super::post::HDR)),
        ];
        device.create_render_pipeline(&gpu::RenderPipelineDescriptor {
            label: Some("Tide3D studio"),
            layout: Some(&layout),
            vertex: gpu::VertexState {
                module: &self.shader,
                entry_point: Some(match mode {
                    Mode::Shadow => "cast_shadow",
                    Mode::ShadowCutout => "cast_cutout",
                    Mode::Terrain => "terrain_vertex",
                    Mode::Direct | Mode::Capture(false, _) => "direct",
                    Mode::Indirect | Mode::Capture(true, _) if self.masked => "from_masked_id",
                    Mode::Indirect | Mode::Capture(true, _) => "from_id",
                }),
                compilation_options: options.clone(),
                buffers: if matches!(mode, Mode::Terrain) {
                    &buffers[..1]
                } else {
                    &buffers
                },
            },
            primitive: gpu::PrimitiveState {
                front_face: if flip_y {
                    gpu::FrontFace::Cw
                } else {
                    gpu::FrontFace::Ccw
                },
                topology: if state.0 & 512 != 0 {
                    gpu::PrimitiveTopology::LineList
                } else {
                    gpu::PrimitiveTopology::TriangleList
                },
                cull_mode: match state.0 & 192 {
                    64 => Some(gpu::Face::Front),
                    128 => Some(gpu::Face::Back),
                    _ => None,
                },
                ..Default::default()
            },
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
                count: if shadow { 1 } else { self.samples() },
                alpha_to_coverage_enabled: !shadow && state.0 & 256 != 0,
                ..Default::default()
            },
            fragment: (format.is_some() || cutout).then_some(gpu::FragmentState {
                module: &self.shader,
                entry_point: Some(if cutout {
                    "shadow_cutout"
                } else if dual {
                    "studio_capture"
                } else if matches!(mode, Mode::Capture(_, _)) {
                    "capture_opaque"
                } else {
                    "studio"
                }),
                compilation_options: options,
                targets: if cutout {
                    &[]
                } else if dual {
                    &targets
                } else {
                    &targets[..1]
                },
            }),
            multiview_mask: None,
            cache: None,
        })
    }

    pub(super) fn samples(&self) -> u32 {
        if self.host.single_sample { 1 } else { SAMPLES }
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
        self.shadow_clip = [Mat4::ZERO; MAX_SHADOW_LAYERS];
        self.layer_count = 0;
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
            self.layer_count = app.shadow_cascades;
            let eye = Mat4::look_to_rh(app.camera.target + dir * (2. * r), -dir, up);
            for i in 0..self.layer_count {
                let size = r / (1 << (self.layer_count - 1 - i)) as f32;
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
        self.origin = None;
        self.transmission = None;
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
        if host.casters != [0; 8] && host.receivers != [0; 8] {
            self.layer_count = host.layers.len() as u32;
            for (dst, &(matrix, _)) in self.shadow_clip.iter_mut().zip(&host.layers) {
                *dst = matrix;
            }
        } else {
            self.layer_count = 0;
            host.shadow_params = Default::default();
        }
        let [r, g, b, density] = host.fog_exp2;
        if density > 0. {
            self.fog = [r, g, b, 0., 0., density, 0., 0.];
        }
        // Reuse the spare two words after linear and exponential fog.
        if let Some(exposure) = host.exposure {
            self.fog[6] = f32::from(host.tone_curve);
            self.fog[7] = exposure;
        }
        self.host = host;
    }

    fn bindings(&self, device: &gpu::Device, source: &gpu::TextureView) -> gpu::BindGroup {
        view_bind(
            device,
            &self.view_layout,
            &self.camera,
            &self.lighting,
            &self.depth,
            &self.environment,
            [&self.projected, source],
        )
    }

    fn rebind(&mut self, device: &gpu::Device) {
        self.view_group = self.bindings(device, &self.environment.transmission);
        if let Some(t) = &self.transmission {
            let bindings = self.bindings(device, &t.scene.color.all);
            let scratch = t
                .scratch
                .as_ref()
                .map(|(color, _)| self.bindings(device, &color.all));
            let t = self.transmission.as_mut().unwrap();
            t.bindings = bindings;
            if let (Some((_, group)), Some(bindings)) = (&mut t.scratch, scratch) {
                *group = bindings;
            }
        }
    }

    pub(super) fn color_group(&self, scratch: bool) -> &gpu::BindGroup {
        self.transmission.as_ref().map_or(&self.view_group, |t| {
            if scratch {
                &t.scratch.as_ref().unwrap().1
            } else {
                &t.bindings
            }
        })
    }

    fn split_winding(&self, batch: &super::Batch) -> i8 {
        if batch.transmission {
            // A glass back-face capture can also accompany a single color draw.
            return if batch.glass_faces.unsigned_abs() == 2 {
                batch.glass_faces
            } else {
                0
            };
        }
        if let super::Key::External(id) = batch.key
            && let Some(row) = self.host.transparent.get(&id)
        {
            return row.winding;
        }
        0
    }

    // Both preparation and submission use the same variant sequence. No
    // second material, mesh upload, visibility list or instance allocation.
    pub(super) fn color_faces(
        &self,
        batch: &super::Batch,
        state: DrawState,
    ) -> impl Iterator<Item = DrawState> + use<> {
        let winding = self.split_winding(batch);
        let back = (winding != 0).then(|| state.face(winding, true));
        back.into_iter()
            .chain(std::iter::once(state.front(winding)))
    }

    pub(super) fn prepare_transparency(
        &mut self,
        device: &gpu::Device,
        batches: &[super::Batch],
        indirect: bool,
    ) {
        let mut count = 0;
        for b in batches.iter().filter(|b| b.count() > 0) {
            count += usize::from(b.transmission);
            if self.split_winding(b) != 0 {
                for face in self.color_faces(b, self.state(b.material_slot())) {
                    self.prepare_variant(device, indirect, face);
                }
            }
        }
        if count == 0 {
            self.transmission = None;
            return;
        }
        let scale = self.host.transmission_scale.unwrap_or(1.);
        let scaled = |dim: u32| ((dim as f32 * scale) as u32).max(1);
        let (width, height) = self.targets.as_ref().unwrap().size;
        let size = (scaled(width), scaled(height));
        let samples = self.samples();
        let scratch = count > 1 || batches.iter().any(|b| b.glass_faces != 0 && b.count() != 0);
        let capture = Capture::select(
            &self.host,
            scratch,
            size == (width, height),
            self.pipeline.as_ref().unwrap().format,
            &device.limits(),
        );
        if self.transmission.as_ref().is_none_or(|t| {
            t.scene.size != size || t.scratch.is_some() != scratch || t.capture != capture
        }) {
            let attachment = |format, mip_level_count, sample_count, extra| {
                device.create_texture(&gpu::TextureDescriptor {
                    label: Some("opaque transmission source"),
                    size: gpu::Extent3d {
                        width: size.0,
                        height: size.1,
                        depth_or_array_layers: 1,
                    },
                    mip_level_count,
                    sample_count,
                    dimension: gpu::TextureDimension::D2,
                    format,
                    usage: gpu::TextureUsages::RENDER_ATTACHMENT | extra,
                    view_formats: &[],
                })
            };
            let levels = size.0.max(size.1).ilog2() + 1;
            let filter = self
                .transmission_filter
                .get_or_insert_with(|| super::post::TransmissionMips::pipeline(device));
            let mut usage = gpu::TextureUsages::TEXTURE_BINDING;
            if samples == 1 && scratch {
                usage |= gpu::TextureUsages::COPY_SRC | gpu::TextureUsages::COPY_DST;
            }
            let hdr = attachment(super::post::HDR, levels, 1, usage);
            let color = super::post::TransmissionMips::new(device, &hdr, &self.sampler, filter);
            let scratch = scratch.then(|| {
                let target = attachment(super::post::HDR, levels, 1, usage);
                super::post::TransmissionMips::new(device, &target, &self.sampler, filter)
            });
            let scratch = scratch.map(|color| {
                let group = self.bindings(device, &color.all);
                (color, group)
            });
            self.transmission = Some(Transmission {
                capture,
                scratch,
                multisample: (samples > 1).then(|| {
                    attachment(super::post::HDR, 1, samples, gpu::TextureUsages::empty())
                        .create_view(&Default::default())
                }),
                bindings: self.bindings(device, &color.all),
                scene: Targets {
                    size,
                    color,
                    depth: if capture == Capture::ColorAndRadiance {
                        self.targets.as_ref().unwrap().depth.clone()
                    } else {
                        attachment(DEPTH, 1, samples, gpu::TextureUsages::empty())
                            .create_view(&Default::default())
                    },
                },
            });
        }
        for b in batches.iter().filter(|b| b.count() > 0) {
            let state = self.state(b.material_slot());
            if b.transmission {
                if b.glass_faces != 0 {
                    let back = state.face(b.glass_faces, true);
                    self.prepare_capture(device, indirect, back);
                }
                if count > 1 {
                    self.prepare_capture(device, indirect, state.front(b.glass_faces));
                }
            } else if !state.blended() {
                self.prepare_capture(device, indirect, state);
            }
        }
    }

    fn prepare_capture(&mut self, device: &gpu::Device, indirect: bool, state: DrawState) {
        let capture = self.transmission.as_ref().unwrap().capture;
        let key = (state, indirect, capture);
        if !self.capture_pipelines.contains_key(&key) {
            let format = match capture {
                Capture::Radiance => super::post::HDR,
                Capture::ColorAndRadiance => self.pipeline.as_ref().unwrap().format,
            };
            let pipeline = self.make_pipeline(
                device,
                Some(format),
                Mode::Capture(indirect, capture),
                state,
            );
            self.capture_pipelines.insert(key, pipeline);
        }
    }

    pub(super) fn filter_transmission(&self, encoder: &mut gpu::CommandEncoder, scratch: bool) {
        let Some(t) = &self.transmission else { return };
        if !scratch {
            t.scene.color.encode(encoder);
        } else if let Some((color, _)) = &t.scratch {
            color.encode(encoder);
        }
    }

    pub(super) fn capture_glass<'a>(
        &self,
        encoder: &'a mut gpu::CommandEncoder,
        scratch: bool,
    ) -> gpu::RenderPass<'a> {
        let t = self.transmission.as_ref().unwrap();
        let alternate = &t.scratch.as_ref().unwrap().0;
        let (source, color) = if scratch {
            (alternate, &t.scene.color)
        } else {
            (&t.scene.color, alternate)
        };
        if t.multisample.is_none() {
            let src = source.first.texture();
            encoder.copy_texture_to_texture(
                src.as_image_copy(),
                color.first.texture().as_image_copy(),
                src.size(),
            );
        }
        let mut pass = encoder.begin_render_pass(&gpu::RenderPassDescriptor {
            label: Some("Accumulate refractive surface"),
            color_attachments: &[Some(gpu::RenderPassColorAttachment {
                view: t.multisample.as_ref().unwrap_or(&color.first),
                resolve_target: t.multisample.as_ref().map(|_| &color.first),
                depth_slice: None,
                ops: gpu::Operations {
                    load: gpu::LoadOp::Load,
                    store: gpu::StoreOp::Store,
                },
            })],
            depth_stencil_attachment: Some(gpu::RenderPassDepthStencilAttachment {
                view: &t.scene.depth,
                depth_ops: Some(gpu::Operations {
                    load: gpu::LoadOp::Load,
                    store: gpu::StoreOp::Store,
                }),
                stencil_ops: None,
            }),
            ..Default::default()
        });
        pass.set_bind_group(0, self.color_group(scratch), &[]);
        pass
    }

    pub(super) fn capture_variant(&self, state: DrawState, indirect: bool) -> &gpu::RenderPipeline {
        &self.capture_pipelines[&(state, indirect, self.transmission.as_ref().unwrap().capture)]
    }
    pub(super) fn captures_color(&self) -> bool {
        self.transmission
            .as_ref()
            .is_some_and(|t| t.capture == Capture::ColorAndRadiance)
    }

    pub(super) fn capture<'a>(
        &self,
        encoder: &'a mut gpu::CommandEncoder,
        target: &gpu::TextureView,
        background: u32,
    ) -> Option<gpu::RenderPass<'a>> {
        let source = self.transmission.as_ref()?;
        let t = &source.scene;
        let channel = |shift: u32| {
            let x = ((background >> shift) & 255) as f64 / 255.;
            if x <= 0.04045 {
                x / 12.92
            } else {
                ((x + 0.055) / 1.055).powf(2.4)
            }
        };
        let dual = self.captures_color();
        let colors = [
            dual.then(|| self.main_attachment(target, background, true, false)),
            Some(gpu::RenderPassColorAttachment {
                view: source.multisample.as_ref().unwrap_or(&t.color.first),
                resolve_target: source.multisample.as_ref().map(|_| &t.color.first),
                depth_slice: None,
                ops: gpu::Operations {
                    load: gpu::LoadOp::Clear(gpu::Color {
                        r: channel(16),
                        g: channel(8),
                        b: channel(0),
                        a: 1.,
                    }),
                    store: if source.multisample.is_some() && source.scratch.is_none() {
                        gpu::StoreOp::Discard
                    } else {
                        gpu::StoreOp::Store
                    },
                },
            }),
        ];
        let mut pass = encoder.begin_render_pass(&gpu::RenderPassDescriptor {
            label: Some(if dual {
                "opaque scene and transmission"
            } else {
                "opaque scene for transmission"
            }),
            color_attachments: if dual { &colors } else { &colors[1..] },
            depth_stencil_attachment: Some(gpu::RenderPassDepthStencilAttachment {
                view: &t.depth,
                depth_ops: Some(gpu::Operations {
                    load: gpu::LoadOp::Clear(1.),
                    store: if dual || source.scratch.is_some() {
                        gpu::StoreOp::Store
                    } else {
                        gpu::StoreOp::Discard
                    },
                }),
                stencil_ops: None,
            }),
            ..Default::default()
        });
        pass.set_bind_group(0, &self.view_group, &[]);
        Some(pass)
    }

    pub(super) fn shadows_active(&self) -> bool {
        self.layer_count > 0
    }

    fn prepare_shadow(&mut self, device: &gpu::Device, queue: &gpu::Queue) {
        // Native cascades retain their existing budget. Each host layer
        // renders its own viewport within the largest requested face.
        let side = match (self.host.side, self.layer_count) {
            (0, 1) => 2048,
            (0, _) => 1024,
            (side, _) => side,
        }
        .min(device.limits().max_texture_dimension_2d);
        if self
            .shadow
            .as_ref()
            .is_none_or(|s| s.side != side || s.layers.len() != self.layer_count as usize)
        {
            let texture = shadow_map(device, side, self.layer_count);
            self.depth = array(&texture);
            self.rebind(device);
            let pipeline = self.make_pipeline(device, None, Mode::Shadow, DrawState::default());
            let layers = (0..self.layer_count)
                .map(|index| {
                    let camera = device.create_buffer(&gpu::BufferDescriptor {
                        label: Some("shadow matrix"),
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
                        clip: None,
                    }
                })
                .collect();
            self.shadow = Some(Shadow {
                pipeline,
                variants: Default::default(),
                layers,
                side,
            });
        }
        // Shadow side and alpha/discard tests are independent. Lazily
        // create only the combinations used by materials casting shadows.
        for (word, &slots) in self.host.casters.iter().enumerate() {
            let mut rest = slots;
            while rest != 0 {
                let slot = word * 32 + rest.trailing_zeros() as usize;
                rest &= rest - 1;
                let idx = self.host.shadow_variant(slot);
                if idx != 0 && self.shadow.as_ref().unwrap().variants[idx].is_none() {
                    let mode = if idx >= 3 {
                        Mode::ShadowCutout
                    } else {
                        Mode::Shadow
                    };
                    let variant =
                        self.make_pipeline(device, None, mode, DrawState(64 * (idx as u16 % 3)));
                    self.shadow.as_mut().unwrap().variants[idx] = Some(variant);
                }
            }
        }
        for (layer, &clip) in self
            .shadow
            .as_mut()
            .unwrap()
            .layers
            .iter_mut()
            .zip(&self.shadow_clip)
        {
            if layer.clip != Some(clip) {
                queue.write_buffer(
                    &layer.camera,
                    0,
                    bytemuck::cast_slice(&clip.to_cols_array()),
                );
                layer.clip = Some(clip);
            }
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
        for (index, layer) in shadow.layers.iter().enumerate() {
            graph.shadow_maps += 1;
            let mut pass = encoder.begin_render_pass(&gpu::RenderPassDescriptor {
                label: Some("shadow pass"),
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
            if let Some(&(_, side)) = self.host.layers.get(index) {
                pass.set_viewport(0., 0., side as f32, side as f32, 0., 1.);
            }
            pass.set_pipeline(&shadow.pipeline);
            pass.set_bind_group(0, &layer.group, &[]);
            // Offscreen objects can cast visible shadows. Don't use eye visibility here.
            let mut active = 0;
            for b in batches.iter().filter(|b| b.count() > 0) {
                if self.host.side > 0 {
                    let slot = usize::from(b.material_slot());
                    if self.host.casters[slot / 32] & (1 << (slot % 32)) == 0 {
                        continue;
                    }
                    let variant = self.host.shadow_variant(slot);
                    if variant != active {
                        pass.set_pipeline(
                            shadow.variants[variant]
                                .as_ref()
                                .unwrap_or(&shadow.pipeline),
                        );
                        active = variant;
                    }
                    if variant >= 3 {
                        pass.set_bind_group(2, b.maps(), &[]);
                    }
                }
                b.meshes[0].bind(&mut pass);
                pass.set_vertex_buffer(1, b.data.as_ref().unwrap().source.slice(..));
                pass.draw_indexed(0..b.meshes[0].count, 0, 0..b.count() as u32);
                graph.shadow_draws += 1;
            }
            if let Some(tiles) = terrain {
                if active != 0 {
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
        let changed = self
            .environment
            .set_background(device, queue, self.host.projector[2] - 2.);
        let pmrem =
            self.host.projector[2] <= -2. && self.environment.ensure_radiance(device, queue);
        if changed || pmrem {
            self.rebind(device);
        }
        if self.shadows_active() {
            self.prepare_shadow(device, queue);
        } else if self.shadow.take().is_some() {
            // Drop every prior attachment and its binding when the final
            // casting light, caster or receiver leaves the view.
            self.depth = array(&shadow_map(device, 1, 1));
            self.rebind(device);
        }
        let samples = self.samples();
        if self.pipeline.as_ref().is_none_or(|p| {
            p.format != format || p.samples != samples || p.bottom_origin != self.host.bottom_origin
        }) {
            self.capture_pipelines.clear();
            self.transmission = None;
            self.pipeline = Some(Pipeline {
                bottom_origin: self.host.bottom_origin,
                format,
                samples,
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
            // An MRT capture may hold a view of the previous main depth.
            self.transmission = None;
            let attachment = |format| {
                device
                    .create_texture(&gpu::TextureDescriptor {
                        label: Some("indexed color/depth attachment"),
                        size: gpu::Extent3d {
                            width: size.0,
                            height: size.1,
                            depth_or_array_layers: 1,
                        },
                        mip_level_count: 1,
                        sample_count: samples,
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
            self.origin = self
                .host
                .bottom_origin
                .then(|| origin::Flip::new(device, format, size));
            self.targets = Some(Targets {
                size,
                color: (samples > 1).then(|| attachment(format)),
                depth: attachment(DEPTH),
            });
        }
        let mut node_program = [[0.; 4]; 128];
        node_program[..self.host.node_program.len()].copy_from_slice(&self.host.node_program);
        let camera = View {
            clip: clip.to_cols_array(),
            eye: eye.extend(1.).to_array(),
            shadow_clip: self.shadow_clip.map(|m| m.to_cols_array()),
            shadow_params: self.host.shadow_params,
            projector_clip: self.host.shadow.to_cols_array(),
            environment: self.environment.params,
            fog: self.fog,
            sky: self.host.sky,
            ground: self.host.ground,
            ortho: self.host.ortho,
            projector: self.host.projector,
            receivers: self.host.receivers,
            vertex_colors: self.host.vertex_colors,
            options: self.host.options,
            material_view: self.host.material_view,
            clipping: self.host.clipping,
            hemisphere: self.host.hemisphere,
            point_decay: self.host.point_decay,
            dynamic_points: self.host.dynamic_points,
            node_program,
            coverage: self.host.coverage,
            atmosphere: self.host.atmosphere,
            settings: [
                size.0 as f32,
                size.1 as f32,
                lod,
                self.host.output.shader_mode(format),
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

    pub(super) fn interleave_transmission(&self) -> bool {
        self.host.interleave_transmission
    }

    pub(super) fn transparent_order(
        &self,
        key: super::Key,
        depth: impl FnOnce() -> f64,
    ) -> [f64; 4] {
        if let super::Key::External(id) = key
            && let Some(row) = self.host.transparent.get(&id)
        {
            let [group, object, object_id] = row.order;
            let z = row.depth.unwrap_or_else(depth);
            return [group, object, -z, object_id];
        }
        [0., 0., -depth(), 0.]
    }

    pub(super) fn state(&self, slot: u8) -> DrawState {
        let i = usize::from(slot);
        let mut state = DrawState::from_options(
            self.host.options[i / 32][i % 32],
            self.host.less_equal_depth,
        )
        .with_surface(self.host.material_view[i / 32][i % 32]);
        // The host's extra point stream is independent of LightBuffer.
        // Keep native App's studio model on its original default pipeline.
        if self.host.sky[3] > 0.
            && !self.lighting.has_direct_lights()
            && self.host.dynamic_points.count[0] == 0
            && !self.shadows_active()
        {
            state.0 |= DrawState::INDIRECT_ONLY;
        }
        let coverage = self.host.coverage[i / 8] >> ((i % 8) * 4);
        if coverage & 1 != 0 {
            state.0 |= 256;
        }
        if coverage & 8 != 0 {
            state.0 |= 512;
        }
        if self.host.depth_only_layer && state.0 & 8 != 0 {
            state.0 |= 1024;
        }
        state
    }

    pub(super) fn prepare_variants(&mut self, device: &gpu::Device, indirect: bool) {
        if self.host.sky[3] == 0. {
            return;
        }
        for slot in 0..=u8::MAX {
            self.prepare_variant(device, indirect, self.state(slot));
        }
    }

    fn prepare_variant(&mut self, device: &gpu::Device, indirect: bool, state: DrawState) {
        let key = (state, indirect);
        let p = self.pipeline.as_ref().unwrap();
        if state == DrawState::default() || p.variants.contains_key(&key) {
            return;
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

    pub(super) fn finish_origin(
        &self,
        encoder: &mut gpu::CommandEncoder,
        target: &gpu::TextureView,
    ) -> usize {
        if let Some(flip) = &self.origin {
            flip.present(encoder, target);
            1
        } else {
            0
        }
    }

    fn main_attachment<'a>(
        &'a self,
        target: &'a gpu::TextureView,
        background: u32,
        clear_color: bool,
        resolve: bool,
    ) -> gpu::RenderPassColorAttachment<'a> {
        let p = self.pipeline.as_ref().unwrap();
        let t = self.targets.as_ref().unwrap();
        let channel = |shift: u32| {
            let x = ((background >> shift) & 255) as f64 / 255.;
            if self.host.output.shader_mode(p.format) == 0. {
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
            // The RGB24 bridge reserves one exact f32 value for a depth-only camera layer.
            a: if self.host.output.writes_depth_alpha() {
                // No fragment in this sample. Treat it as beyond the far plane.
                65504.
            } else if background == 0x0100_0000 {
                0.
            } else {
                1.
            },
        };
        gpu::RenderPassColorAttachment {
            view: t.color.as_ref().unwrap_or(target),
            resolve_target: t
                .color
                .as_ref()
                .filter(|_| resolve)
                .map(|_| self.origin.as_ref().map_or(target, |f| &f.resolved)),
            depth_slice: None,
            ops: gpu::Operations {
                load: if clear_color {
                    gpu::LoadOp::Clear(clear)
                } else {
                    gpu::LoadOp::Load
                },
                store: if resolve && t.color.is_some() {
                    gpu::StoreOp::Discard
                } else {
                    gpu::StoreOp::Store
                },
            },
        }
    }

    pub(super) fn begin<'a>(
        &self,
        encoder: &'a mut gpu::CommandEncoder,
        target: &gpu::TextureView,
        background: u32,
        indirect: bool,
        step: ColorStep,
    ) -> gpu::RenderPass<'a> {
        let t = self.targets.as_ref().unwrap();
        let clear = step.first && !self.captures_color();
        let mut pass = encoder.begin_render_pass(&gpu::RenderPassDescriptor {
            label: Some("Tide3D indexed scene"),
            color_attachments: &[Some(
                self.main_attachment(target, background, clear, step.last),
            )],
            depth_stencil_attachment: Some(gpu::RenderPassDepthStencilAttachment {
                view: &t.depth,
                depth_ops: Some(gpu::Operations {
                    load: if clear {
                        gpu::LoadOp::Clear(1.)
                    } else {
                        gpu::LoadOp::Load
                    },
                    store: if step.last {
                        gpu::StoreOp::Discard
                    } else {
                        gpu::StoreOp::Store
                    },
                }),
                stencil_ops: None,
            }),
            ..Default::default()
        });
        pass.set_pipeline(self.variant(DrawState::default(), indirect));
        pass.set_bind_group(0, self.color_group(step.scratch), &[]);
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
fn transmission_shares_only_matching_color_and_depth_attachments() {
    use Capture::{ColorAndRadiance, Radiance};
    let view = HostView::default();
    let limits = gpu::Limits::default();
    let select = |view: &HostView, scratch, full_size, limits: &gpu::Limits| {
        Capture::select(
            view,
            scratch,
            full_size,
            gpu::TextureFormat::Rgba8Unorm,
            limits,
        )
    };
    assert_eq!(select(&view, false, true, &limits), ColorAndRadiance);
    assert_eq!(select(&view, false, false, &limits), Radiance);
    assert_eq!(select(&view, true, true, &limits), Radiance);
    let mut limited = limits.clone();
    limited.max_color_attachments = 1;
    assert_eq!(select(&view, false, true, &limited), Radiance);
    limited.max_color_attachments = 2;
    limited.max_color_attachment_bytes_per_sample = 8;
    assert_eq!(select(&view, false, true, &limited), Radiance);
    let mut auxiliary = HostView {
        output: CameraOutput::ColorDepth,
        ..Default::default()
    };
    assert_eq!(select(&auxiliary, false, true, &limits), Radiance);
    auxiliary.output = CameraOutput::Linear;
    assert_eq!(select(&auxiliary, false, true, &limits), ColorAndRadiance);
    auxiliary.coverage[31] = 4 << 28;
    assert_eq!(select(&auxiliary, false, true, &limits), Radiance);
}

#[test]
fn pcf_shadow_variants_are_independent_of_flat_shading() {
    let mut host = HostView::default();
    host.options[1][1] = 16;
    assert_eq!(host.shadow_variant(33), 1);
    host.options[1][1] |= 4;
    assert_eq!(host.shadow_variant(33), 1);
    host.node_masks[1] = 2;
    assert_eq!(host.shadow_variant(33), 4);
    host.options[1][1] = 2;
    assert_eq!(host.shadow_variant(33), 5);
    host.options[1][1] = 0;
    assert_eq!(host.shadow_variant(33), 3);
    host.node_masks[1] = 0;
    assert_eq!(host.shadow_variant(33), 0);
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
fn node_variant_distinguishes_stages_from_envmap_metadata() {
    let plain = DrawState::from_options(16, true);
    let program = plain.with_surface(1 << 24);
    assert_ne!(program, plain);
    // Both stages and output-only programs need the interpreter, as do
    // back-face and front-face permutations for transparent color draws.
    for info in [1 << 31, (1 << 31) | (5 << 24), (48 << 24) | (7 << 16)] {
        assert_eq!(plain.with_surface(info), program);
        for back in [true, false] {
            assert_eq!(
                program.face(1, back),
                plain.face(1, back).with_surface(info)
            );
        }
    }
    for info in [0, 32 << 4, 1, 0xff7f0002, 0x80000003] {
        assert_eq!(plain.with_surface(info), plain);
    }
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

#[cfg(not(target_arch = "wasm32"))]
#[test]
#[ignore = "requires a wgpu adapter"]
fn shadow_attachments_resize_and_retire() -> Result<(), Box<dyn std::error::Error>> {
    let adapter =
        pollster::block_on(gpu::Instance::default().request_adapter(&Default::default()))?;
    let (device, queue) = pollster::block_on(adapter.request_device(&Default::default()))?;
    let mut raster = Raster::new(&device, false, false);
    for (points, side, receive) in [
        (2, 64, true),
        (1, 128, true),
        (1, 128, false),
        (2, 64, true),
        (0, 64, true),
    ] {
        let mut host = HostView::default();
        host.receivers[0] = u32::from(receive);
        host.casters[0] = 2;
        for slot in 1..=points {
            host.add_shadow(slot, side as f32, [0., 0., 1., 1.], &[Mat4::IDENTITY; 6])?;
        }
        raster.set_host_view(host);
        raster.prepare(
            &device,
            &queue,
            gpu::TextureFormat::Rgba8Unorm,
            (16, 16),
            (Mat4::IDENTITY, Vec3::Z),
            0.,
        );
        let texture = raster.depth.texture();
        if points == 0 || !receive {
            assert!(raster.shadow.is_none());
            assert_eq!((texture.width(), texture.depth_or_array_layers()), (1, 1));
        } else {
            assert_eq!(raster.shadow.as_ref().unwrap().layers.len(), points * 6);
            assert_eq!(
                (texture.width(), texture.depth_or_array_layers()),
                (side, points as u32 * 6)
            );
        }
        queue.submit([]);
    }
    Ok(())
}
