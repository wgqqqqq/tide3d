//! Indexed, opaque triangle rendering for host-owned frames.
#[path = "skin.rs"]
mod skin;
use crate::{Frame, Mat4, Mesh, Texture, Vec3, Vertex};
pub use skin::{SkinBinding, SkinVertex};
use std::{collections::HashMap, sync::Arc};
use wgpu::{self as gpu, util::DeviceExt};

const SAMPLES: u32 = 4;
const DEPTH: gpu::TextureFormat = gpu::TextureFormat::Depth32Float;

/// Perspective projection with +Y up, looking down local -Z.
/// The vertical field of view is in radians. Require 0 < near < far.
#[derive(Clone, Copy, Debug)]
pub struct PerspectiveCamera {
    pub eye: Vec3,
    pub target: Vec3,
    pub fov_y: f32,
    pub near: f32,
    pub far: f32,
}

impl PerspectiveCamera {
    pub fn view_projection(&self, aspect: f32) -> Mat4 {
        let direction = (self.target - self.eye).normalize_or(-Vec3::Z);
        let up = if direction.y.abs() > 0.9999 {
            Vec3::Z
        } else {
            Vec3::Y
        };
        Mat4::perspective_rh(self.fov_y, aspect, self.near, self.far)
            * Mat4::look_to_rh(self.eye, direction, up)
    }
}

#[repr(C)]
#[derive(Clone, Copy, bytemuck::Pod, bytemuck::Zeroable)]
struct View {
    view_projection: [f32; 16],
    eye: [f32; 4],
}

#[repr(C)]
#[derive(Clone, Copy, PartialEq, bytemuck::Pod, bytemuck::Zeroable)]
struct Object {
    model: [f32; 16],
    normal_matrix: [f32; 16],
    base_color: [f32; 4],
    factors: [f32; 4],
}

impl Object {
    fn from_mesh(mesh: &Mesh) -> Self {
        Self {
            model: mesh.transform.to_cols_array(),
            normal_matrix: mesh.transform.inverse().transpose().to_cols_array(),
            base_color: mesh.material.base_color,
            factors: [mesh.material.metallic, mesh.material.roughness, 0., 0.],
        }
    }
}

struct Primitive {
    vertices: gpu::Buffer,
    indices: gpu::Buffer,
    uniform: gpu::Buffer,
    bindings: gpu::BindGroup,
    previous: Mesh,
}

impl Primitive {
    fn update_object(&mut self, queue: &gpu::Queue, mesh: &Mesh) {
        let previous = &mut self.previous;
        // validate_update already checked texture identity. Do not compare
        // the shared RGBA bytes on the animation path.
        if previous.transform != mesh.transform
            || previous.material.base_color != mesh.material.base_color
            || previous.material.metallic != mesh.material.metallic
            || previous.material.roughness != mesh.material.roughness
        {
            let object = Object::from_mesh(mesh);
            queue.write_buffer(&self.uniform, 0, bytemuck::bytes_of(&object));
            previous.transform = mesh.transform;
            previous.material = mesh.material.clone();
        }
    }
}

struct Targets {
    size: (u32, u32),
    color: gpu::TextureView,
    depth: gpu::TextureView,
}

struct Pipelines {
    format: gpu::TextureFormat,
    mesh: gpu::RenderPipeline,
    ocean: gpu::RenderPipeline,
}

/// One instance per device and view. Upload on asset changes and update on
/// animated poses. The host submits the frame before recording the next view.
/// Meshes are double sided and opaque. UVs wrap and sample sRGB textures.
pub struct MeshRenderer {
    layout: gpu::BindGroupLayout,
    shader: gpu::ShaderModule,
    sampler: gpu::Sampler,
    camera: gpu::Buffer,
    meshes: Vec<Primitive>,
    pipelines: Option<Pipelines>,
    targets: Option<Targets>,
    skinning: Option<skin::Skinning>,
}

impl MeshRenderer {
    pub fn new(device: &gpu::Device) -> Self {
        let uniform = |binding, size| gpu::BindGroupLayoutEntry {
            binding,
            visibility: gpu::ShaderStages::VERTEX_FRAGMENT,
            ty: gpu::BindingType::Buffer {
                ty: gpu::BufferBindingType::Uniform,
                has_dynamic_offset: false,
                min_binding_size: gpu::BufferSize::new(size),
            },
            count: None,
        };
        let layout = device.create_bind_group_layout(&gpu::BindGroupLayoutDescriptor {
            label: Some("mesh resources"),
            entries: &[
                uniform(0, size_of::<View>() as u64),
                uniform(1, size_of::<Object>() as u64),
                gpu::BindGroupLayoutEntry {
                    binding: 2,
                    visibility: gpu::ShaderStages::FRAGMENT,
                    ty: gpu::BindingType::Texture {
                        sample_type: gpu::TextureSampleType::Float { filterable: true },
                        view_dimension: gpu::TextureViewDimension::D2,
                        multisampled: false,
                    },
                    count: None,
                },
                gpu::BindGroupLayoutEntry {
                    binding: 3,
                    visibility: gpu::ShaderStages::FRAGMENT,
                    ty: gpu::BindingType::Sampler(gpu::SamplerBindingType::Filtering),
                    count: None,
                },
            ],
        });
        let shader = device.create_shader_module(gpu::include_wgsl!("mesh.wgsl"));
        let sampler = device.create_sampler(&gpu::SamplerDescriptor {
            address_mode_u: gpu::AddressMode::Repeat,
            address_mode_v: gpu::AddressMode::Repeat,
            mag_filter: gpu::FilterMode::Linear,
            min_filter: gpu::FilterMode::Linear,
            ..Default::default()
        });
        let camera = device.create_buffer(&gpu::BufferDescriptor {
            label: Some("mesh camera"),
            size: size_of::<View>() as u64,
            usage: gpu::BufferUsages::UNIFORM | gpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        Self {
            layout,
            shader,
            sampler,
            camera,
            meshes: vec![],
            pipelines: None,
            targets: None,
            skinning: None,
        }
    }

    /// Replace all primitives. Validate the whole batch before allocating or
    /// scheduling writes. Repeated references to one image share a GPU texture.
    pub fn upload(
        &mut self,
        device: &gpu::Device,
        queue: &gpu::Queue,
        meshes: &[Mesh],
    ) -> Result<(), String> {
        self.upload_skinned(device, queue, meshes, &[]).map(|_| ())
    }

    /// Upload geometry and opt into compute skinning. Returns false for an
    /// empty binding list or unsupported limits. In that case the original
    /// meshes remain available for CPU sampling and update.
    pub fn upload_skinned(
        &mut self,
        device: &gpu::Device,
        queue: &gpu::Queue,
        meshes: &[Mesh],
        bindings: &[SkinBinding],
    ) -> Result<bool, String> {
        let limits = device.limits();
        for (i, mesh) in meshes.iter().enumerate() {
            validate(mesh, &limits).map_err(|reason| format!("mesh {i}: {reason}"))?;
        }
        let use_gpu = skin::supported(&limits, meshes, bindings)?;
        let mut vertex_usage = gpu::BufferUsages::VERTEX | gpu::BufferUsages::COPY_DST;
        if use_gpu {
            vertex_usage |= gpu::BufferUsages::STORAGE | gpu::BufferUsages::COPY_SRC;
        }
        let mut images = HashMap::new();
        self.meshes = meshes
            .iter()
            .map(|mesh| {
                let image = mesh.material.texture.as_ref();
                let view = images
                    .entry(image.map(Arc::as_ptr))
                    .or_insert_with(|| upload_texture(device, queue, image.map(Arc::as_ref)));
                let buffer = |label, usage, contents| {
                    device.create_buffer_init(&gpu::util::BufferInitDescriptor {
                        label: Some(label),
                        contents,
                        usage,
                    })
                };
                let vertices = buffer(
                    "mesh vertices",
                    vertex_usage,
                    bytemuck::cast_slice(&mesh.vertices),
                );
                let indices = buffer(
                    "mesh indices",
                    gpu::BufferUsages::INDEX,
                    bytemuck::cast_slice(&mesh.indices),
                );
                let object = Object::from_mesh(mesh);
                let uniform = buffer(
                    "mesh transform and material",
                    gpu::BufferUsages::UNIFORM | gpu::BufferUsages::COPY_DST,
                    bytemuck::bytes_of(&object),
                );
                let bindings = device.create_bind_group(&gpu::BindGroupDescriptor {
                    label: Some("mesh"),
                    layout: &self.layout,
                    entries: &[
                        gpu::BindGroupEntry {
                            binding: 0,
                            resource: self.camera.as_entire_binding(),
                        },
                        gpu::BindGroupEntry {
                            binding: 1,
                            resource: uniform.as_entire_binding(),
                        },
                        gpu::BindGroupEntry {
                            binding: 2,
                            resource: gpu::BindingResource::TextureView(view),
                        },
                        gpu::BindGroupEntry {
                            binding: 3,
                            resource: gpu::BindingResource::Sampler(&self.sampler),
                        },
                    ],
                });
                Primitive {
                    vertices,
                    indices,
                    uniform,
                    bindings,
                    previous: mesh.clone(),
                }
            })
            .collect();
        self.skinning = use_gpu.then(|| skin::Skinning::new(device, &self.meshes, bindings));
        Ok(use_gpu)
    }

    /// Switch to CPU geometry, releasing any active skin bindings.
    /// Reuse allocations and write only the changed geometry and uniforms.
    /// Changing the indices, vertex count or texture identity requires upload.
    pub fn update(&mut self, queue: &gpu::Queue, meshes: &[Mesh]) -> Result<(), String> {
        if meshes.len() != self.meshes.len() {
            return Err("mesh count changed, call upload".into());
        }
        for (i, (primitive, mesh)) in self.meshes.iter().zip(meshes).enumerate() {
            validate_update(&primitive.previous, mesh)
                .map_err(|reason| format!("mesh {i}: {reason}"))?;
        }
        let restore_vertices = self.skinning.take().is_some();
        for (primitive, mesh) in self.meshes.iter_mut().zip(meshes) {
            let previous = &mut primitive.previous;
            if restore_vertices || mesh.vertices != previous.vertices {
                queue.write_buffer(&primitive.vertices, 0, bytemuck::cast_slice(&mesh.vertices));
                previous.vertices.copy_from_slice(&mesh.vertices);
            }
            primitive.update_object(queue, mesh);
        }
        Ok(())
    }

    /// Drop asset buffers, bindings, CPU snapshots and multisampled targets.
    /// Retain the shader and pipeline cache for use by the next asset.
    pub fn clear(&mut self) {
        self.skinning = None;
        self.meshes.clear();
        self.targets = None;
    }

    pub fn draw(&mut self, frame: Frame<'_>, camera: &PerspectiveCamera) {
        let Frame {
            device,
            queue,
            target,
            format,
            size,
            encoder,
        } = frame;
        if size.0 == 0 || size.1 == 0 {
            return;
        }
        if self.pipelines.as_ref().is_none_or(|p| p.format != format) {
            self.pipelines = Some(Pipelines::new(device, &self.shader, &self.layout, format));
            self.targets = None;
        }
        let pipelines = self.pipelines.as_ref().unwrap();
        if self.targets.as_ref().is_none_or(|t| t.size != size) {
            self.targets = Some(Targets::new(device, size, format));
        }
        let targets = self.targets.as_ref().unwrap();
        let view = View {
            view_projection: camera
                .view_projection(size.0 as f32 / size.1 as f32)
                .to_cols_array(),
            eye: camera.eye.extend(1.).to_array(),
        };
        queue.write_buffer(&self.camera, 0, bytemuck::bytes_of(&view));
        let mut pass = encoder.begin_render_pass(&gpu::RenderPassDescriptor {
            label: Some("Tide3D mesh"),
            color_attachments: &[Some(gpu::RenderPassColorAttachment {
                view: &targets.color,
                resolve_target: Some(target),
                depth_slice: None,
                ops: gpu::Operations {
                    load: gpu::LoadOp::Clear(gpu::Color::BLACK),
                    store: gpu::StoreOp::Discard,
                },
            })],
            depth_stencil_attachment: Some(gpu::RenderPassDepthStencilAttachment {
                view: &targets.depth,
                depth_ops: Some(gpu::Operations {
                    load: gpu::LoadOp::Clear(1.),
                    store: gpu::StoreOp::Discard,
                }),
                stencil_ops: None,
            }),
            ..Default::default()
        });
        pass.set_pipeline(&pipelines.mesh);
        for primitive in &self.meshes {
            pass.set_bind_group(0, &primitive.bindings, &[]);
            pass.set_vertex_buffer(0, primitive.vertices.slice(..));
            pass.set_index_buffer(primitive.indices.slice(..), gpu::IndexFormat::Uint32);
            pass.draw_indexed(0..primitive.previous.indices.len() as u32, 0, 0..1);
        }
        pass.set_pipeline(&pipelines.ocean);
        pass.draw(0..3, 0..1);
    }
}

impl Targets {
    fn new(device: &gpu::Device, size: (u32, u32), format: gpu::TextureFormat) -> Self {
        let attachment = |format| {
            device
                .create_texture(&gpu::TextureDescriptor {
                    label: Some("mesh MSAA"),
                    size: gpu::Extent3d {
                        width: size.0,
                        height: size.1,
                        depth_or_array_layers: 1,
                    },
                    mip_level_count: 1,
                    sample_count: SAMPLES,
                    dimension: gpu::TextureDimension::D2,
                    format,
                    usage: gpu::TextureUsages::RENDER_ATTACHMENT,
                    view_formats: &[],
                })
                .create_view(&Default::default())
        };
        Self {
            size,
            color: attachment(format),
            depth: attachment(DEPTH),
        }
    }
}

impl Pipelines {
    fn new(
        device: &gpu::Device,
        shader: &gpu::ShaderModule,
        resources: &gpu::BindGroupLayout,
        format: gpu::TextureFormat,
    ) -> Self {
        let layout = device.create_pipeline_layout(&gpu::PipelineLayoutDescriptor {
            label: Some("mesh layout"),
            bind_group_layouts: &[Some(resources)],
            immediate_size: 0,
        });
        let attributes = gpu::vertex_attr_array![0 => Float32x3, 1 => Float32x3, 2 => Float32x2];
        let buffers = [Some(gpu::VertexBufferLayout {
            array_stride: size_of::<Vertex>() as u64,
            step_mode: gpu::VertexStepMode::Vertex,
            attributes: &attributes,
        })];
        let pipeline = |geometry: bool| {
            device.create_render_pipeline(&gpu::RenderPipelineDescriptor {
                label: Some(if geometry {
                    "indexed GGX"
                } else {
                    "background"
                }),
                layout: geometry.then_some(&layout),
                vertex: gpu::VertexState {
                    module: shader,
                    entry_point: Some(if geometry { "mesh" } else { "fullscreen" }),
                    compilation_options: Default::default(),
                    buffers: if geometry { &buffers } else { &[] },
                },
                primitive: gpu::PrimitiveState::default(),
                depth_stencil: Some(gpu::DepthStencilState {
                    format: DEPTH,
                    depth_write_enabled: Some(geometry),
                    depth_compare: Some(if geometry {
                        gpu::CompareFunction::Less
                    } else {
                        gpu::CompareFunction::Equal
                    }),
                    stencil: Default::default(),
                    bias: Default::default(),
                }),
                multisample: gpu::MultisampleState {
                    count: SAMPLES,
                    ..Default::default()
                },
                fragment: Some(gpu::FragmentState {
                    module: shader,
                    entry_point: Some(if geometry { "shade" } else { "ocean" }),
                    compilation_options: Default::default(),
                    targets: &[Some(gpu::ColorTargetState::from(format))],
                }),
                multiview_mask: None,
                cache: None,
            })
        };
        Self {
            format,
            mesh: pipeline(true),
            ocean: pipeline(false),
        }
    }
}

fn upload_texture(
    device: &gpu::Device,
    queue: &gpu::Queue,
    image: Option<&Texture>,
) -> gpu::TextureView {
    let (width, height, pixels) = image.map_or((1, 1, &[255u8; 4][..]), |t| {
        (t.width, t.height, t.rgba.as_slice())
    });
    device
        .create_texture_with_data(
            queue,
            &gpu::TextureDescriptor {
                label: Some("base color"),
                size: gpu::Extent3d {
                    width,
                    height,
                    depth_or_array_layers: 1,
                },
                mip_level_count: 1,
                sample_count: 1,
                dimension: gpu::TextureDimension::D2,
                format: gpu::TextureFormat::Rgba8UnormSrgb,
                usage: gpu::TextureUsages::TEXTURE_BINDING,
                view_formats: &[],
            },
            gpu::util::TextureDataOrder::LayerMajor,
            pixels,
        )
        .create_view(&Default::default())
}

fn validate(mesh: &Mesh, limits: &gpu::Limits) -> Result<(), &'static str> {
    if mesh.indices.is_empty()
        || !mesh.indices.len().is_multiple_of(3)
        || mesh.indices.len() > u32::MAX as usize
    {
        return Err("expected a nonempty list of triangles");
    }
    if std::mem::size_of_val(mesh.vertices.as_slice()) as u64 > limits.max_buffer_size
        || std::mem::size_of_val(mesh.indices.as_slice()) as u64 > limits.max_buffer_size
    {
        return Err("mesh exceeds device buffer limit");
    }
    if mesh
        .indices
        .iter()
        .any(|&i| i as usize >= mesh.vertices.len())
    {
        return Err("vertex index out of range");
    }
    if let Some(t) = &mesh.material.texture {
        let valid = 1..=limits.max_texture_dimension_2d;
        if !valid.contains(&t.width)
            || !valid.contains(&t.height)
            || t.width
                .checked_mul(t.height)
                .and_then(|px| px.checked_mul(4))
                .map(|size| size as usize)
                != Some(t.rgba.len())
        {
            return Err("invalid RGBA texture size");
        }
    }
    validate_pose(mesh)?;
    validate_vertices(mesh)
}

fn validate_update(old: &Mesh, new: &Mesh) -> Result<(), &'static str> {
    if old.indices != new.indices {
        return Err("topology changed, call upload");
    }
    validate_object_update(old, new)?;
    validate_vertices(new)
}

fn validate_object_update(old: &Mesh, new: &Mesh) -> Result<(), &'static str> {
    if old.indices.len() != new.indices.len() || old.vertices.len() != new.vertices.len() {
        return Err("topology changed, call upload");
    }
    if old.material.texture.as_ref().map(Arc::as_ptr)
        != new.material.texture.as_ref().map(Arc::as_ptr)
    {
        return Err("texture changed, call upload");
    }
    validate_pose(new)
}

fn validate_pose(mesh: &Mesh) -> Result<(), &'static str> {
    let determinant = mesh.transform.determinant();
    if !mesh.transform.is_finite() || !determinant.is_finite() || determinant == 0. {
        return Err("expected an invertible world matrix");
    }
    let material = &mesh.material;
    if !material
        .base_color
        .into_iter()
        .chain([material.roughness, material.metallic])
        .all(|x| (0.0..=1.0).contains(&x))
    {
        return Err("material factors must be in 0..=1");
    }
    Ok(())
}

fn validate_vertices(mesh: &Mesh) -> Result<(), &'static str> {
    if !bytemuck::cast_slice::<Vertex, f32>(&mesh.vertices)
        .iter()
        .all(|x| x.is_finite())
    {
        return Err("nonfinite vertex data");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Material;

    pub(super) fn triangle() -> Mesh {
        Mesh {
            vertices: [[-1., -1., 0.], [1., -1., 0.], [0., 1., 0.]]
                .map(|position| Vertex {
                    position,
                    normal: [0., 0., 1.],
                    uv: [0., 0.],
                })
                .to_vec(),
            indices: vec![0, 1, 2],
            transform: Mat4::IDENTITY,
            material: Material {
                texture: Some(Arc::new(Texture {
                    width: 1,
                    height: 1,
                    rgba: vec![220, 60, 20, 255],
                })),
                ..Default::default()
            },
        }
    }

    #[test]
    fn perspective_maps_near_and_far_to_webgpu_depth_range() {
        let mut camera = PerspectiveCamera {
            eye: Vec3::ZERO,
            target: -Vec3::Z,
            fov_y: std::f32::consts::FRAC_PI_2,
            near: 0.1,
            far: 100.,
        };
        let vp = camera.view_projection(2.);
        assert!(vp.project_point3(-Vec3::Z * camera.near).z.abs() < 1e-6);
        assert!((vp.project_point3(-Vec3::Z * camera.far).z - 1.).abs() < 1e-6);
        assert!((vp.project_point3(Vec3::new(2., 1., -1.)).x - 1.).abs() < 1e-6);
        camera.target = -Vec3::Y;
        assert!(camera.view_projection(1.).is_finite());
    }

    #[test]
    fn invalid_geometry_is_rejected_before_upload() {
        let limits = gpu::Limits::default();
        let mut mesh = triangle();
        assert!(validate(&mesh, &limits).is_ok());
        mesh.indices[2] = 3;
        assert!(validate(&mesh, &limits).is_err());
        mesh.indices.pop();
        assert!(validate(&mesh, &limits).is_err());
        mesh.indices.push(2);
        Arc::make_mut(mesh.material.texture.as_mut().unwrap())
            .rgba
            .pop();
        assert!(validate(&mesh, &limits).is_err());
        mesh.material.texture = None;
        mesh.transform = Mat4::from_scale(Vec3::new(1., 0., 1.));
        assert!(validate(&mesh, &limits).is_err());
    }

    #[test]
    fn updating_pose_preserves_topology_and_texture_identity() {
        let original = triangle();
        let mut mesh = original.clone();
        mesh.vertices[0].position[2] += 0.1;
        mesh.transform = Mat4::from_scale(Vec3::new(2., 1., -1.));
        mesh.material.metallic = 0.8;
        assert!(validate_update(&original, &mesh).is_ok());
        let normal_matrix = Mat4::from_cols_array(&Object::from_mesh(&mesh).normal_matrix);
        assert_eq!(
            normal_matrix.transform_vector3(Vec3::ONE),
            Vec3::new(0.5, 1., -1.)
        );
        mesh.indices.swap(0, 1);
        assert!(validate_update(&original, &mesh).is_err());
        mesh.indices.swap(0, 1);
        mesh.material.texture = triangle().material.texture;
        assert!(validate_update(&original, &mesh).is_err());
        mesh.material.texture = original.material.texture.clone();
        mesh.vertices[0].position[0] = f32::NAN;
        assert!(validate_update(&original, &mesh).is_err());
    }
}
