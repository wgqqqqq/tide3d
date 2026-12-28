//! Evaluate one glTF skeleton for a crowd in one compute dispatch.
//! Each actor owns a clock. Meshes, original animation tracks and inverse
//! binds are shared. A vertex or compute pass consumes the resulting palettes.
mod actors;
mod visibility;
pub use actors::{ActorUploads, ActorsMut};
use visibility::Visibility;
pub(crate) mod scene;
use crate::{Mat4, Quat, Vec3, characters::AnimationMixer};
use bytemuck::{Pod, Zeroable};
use tide3d_gltf::{Channel, Model};
use wgpu::{self as gpu, BufferUsages as Usage, util::DeviceExt};

const LANES: u32 = 64;

/// Phase offset in clip seconds at the action start and signed playback rate.
/// A zero speed holds the pose. Looping actions wrap at the clip boundary.
#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq, Pod, Zeroable)]
pub struct Playback {
    pub offset: f32,
    pub speed: f32,
}

impl Default for Playback {
    fn default() -> Self {
        Self {
            offset: 0.,
            speed: 1.,
        }
    }
}

impl Playback {
    fn valid(self) -> bool {
        self.offset.is_finite() && self.speed.is_finite()
    }
}

#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable)]
struct Node {
    matrix: [f32; 16],
    parent: u32,
    fixed: u32,
    translation: [u32; 2],
    rotation: [u32; 2],
    scale: [u32; 2],
}

#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable)]
struct Joint {
    inverse_bind: [f32; 16],
    node: u32,
    pad: [u32; 3],
}

#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable)]
struct Key {
    value: [f32; 4],
    time: f32,
}

struct Clip {
    node_count: usize,
    durations: Vec<f32>,
    nodes: Vec<Node>,
    joints: Vec<Joint>,
    keys: Vec<Key>,
}

fn channel<T: Copy>(
    keys: &mut Vec<Key>,
    channel: Channel<'_, T>,
    pack: impl Fn(T) -> [f32; 4],
) -> [u32; 2] {
    let start = keys.len() as u32;
    // The GLB loader limits decoded data to well below 2^31 keys.
    let count = match channel {
        Channel::Constant(v) => {
            keys.push(Key {
                value: pack(v),
                time: 0.,
            });
            1
        }
        Channel::Keys {
            times,
            values,
            step,
        } => {
            keys.extend(times.iter().zip(values).map(|(&time, &v)| Key {
                time,
                value: pack(v),
            }));
            times.len() as u32 | ((step as u32) << 31)
        }
    };
    [start, count]
}

impl Clip {
    fn pack(model: &Model, skin: usize) -> Result<Self, String> {
        if model.clips().is_empty() {
            return Err("crowd requires an animation clip".into());
        }
        let skeleton = model.skeleton(skin).ok_or("unknown skeleton")?;
        let mut keys = Vec::new();
        let vector = |v: Vec3| v.extend(0.).to_array();
        let node_count = skeleton.nodes.len();
        // A file can have many tiny clips referencing the same hierarchy.
        // Bound expansion of constant channels before allocating device data.
        if node_count.saturating_mul(model.clips().len()) > (128 << 20) / size_of::<Node>() {
            return Err("crowd animation hierarchy too large".into());
        }
        let mut nodes = Vec::with_capacity(node_count * model.clips().len());
        let mut append = |skeleton: &tide3d_gltf::Skeleton<'_>| {
            nodes.extend(skeleton.nodes.iter().map(|node| Node {
                matrix: node.matrix.unwrap_or(Mat4::IDENTITY).to_cols_array(),
                parent: node.parent.map_or(u32::MAX, |i| i as u32),
                fixed: node.matrix.is_some() as u32,
                translation: channel(&mut keys, node.translation, vector),
                rotation: channel(&mut keys, node.rotation, |q: Quat| q.to_array()),
                scale: channel(&mut keys, node.scale, vector),
            }));
        };
        append(&skeleton);
        for index in 1..model.clips().len() {
            append(&model.skeleton_for_clip(skin, index).ok_or("missing clip")?);
        }
        let joints = skeleton
            .joints
            .iter()
            .map(|(node, matrix)| Joint {
                node: *node as u32,
                inverse_bind: matrix.to_cols_array(),
                pad: [0; 3],
            })
            .collect();
        Ok(Self {
            node_count,
            durations: model.clips().iter().map(|c| c.duration).collect(),
            nodes,
            joints,
            keys,
        })
    }

    fn sizes(&self, count: usize, limits: &gpu::Limits) -> Option<CrowdStats> {
        let actors = u32::try_from(count).ok()?;
        if count == 0
            || actors.div_ceil(LANES) > limits.max_compute_workgroups_per_dimension
            || limits.max_compute_invocations_per_workgroup < LANES
            || limits.max_compute_workgroup_size_x < LANES
            || limits.max_compute_workgroup_size_y == 0
            || limits.max_compute_workgroup_size_z == 0
            || limits.max_storage_buffers_per_shader_stage < 6
            || limits.max_uniform_buffers_per_shader_stage == 0
            || limits.max_buffers_and_acceleration_structures_per_shader_stage < 7
            || limits.max_bindings_per_bind_group < 7
            || limits.max_bind_groups == 0
            || limits.max_uniform_buffer_binding_size < 48
        {
            return None;
        }
        let capacity = limits
            .max_storage_buffer_binding_size
            .min(limits.max_buffer_size);
        let array = |len: usize, stride: u64| {
            let elements = u32::try_from(len).ok()?.checked_mul(actors)?;
            let size = u64::from(elements) * stride;
            (size <= capacity).then_some(size)
        };
        let sizes = [
            size_of_val(self.nodes.as_slice()),
            size_of_val(self.keys.as_slice()),
            size_of_val(self.joints.as_slice()),
        ];
        if sizes.iter().any(|&bytes| bytes as u64 > capacity) {
            return None;
        }
        Some(CrowdStats {
            actors,
            nodes: self.node_count as u32,
            joints: self.joints.len() as u32,
            clip_bytes: sizes.into_iter().map(|s| s as u64).sum(),
            playback_bytes: array(1, size_of::<Playback>() as u64)?,
            scratch_bytes: array(self.node_count, 64)?,
            palette_bytes: array(self.joints.len(), 64)?,
        })
    }
}

/// Exact storage payload sizes. Excludes the frame uniform and backend overhead.
#[derive(Debug, Clone, Copy)]
pub struct CrowdStats {
    pub actors: u32,
    pub nodes: u32,
    pub joints: u32,
    pub clip_bytes: u64,
    pub playback_bytes: u64,
    pub scratch_bytes: u64,
    pub palette_bytes: u64,
}

/// A shared animation library, one skin and a fixed number of actor slots.
/// The host owns command submission and may reuse this crowd across frames.
pub struct Crowd {
    shared: [gpu::Buffer; 4],
    stats: CrowdStats,
    durations: Vec<f32>,
    playback: gpu::Buffer,
    time: gpu::Buffer,
    palette: gpu::Buffer,
    group: gpu::BindGroup,
    pipeline: gpu::ComputePipeline,
}

fn pose_group(
    device: &gpu::Device,
    pipeline: &gpu::ComputePipeline,
    shared: &[gpu::Buffer; 4],
    playback: &gpu::Buffer,
    palette: &gpu::Buffer,
    time: &gpu::Buffer,
) -> gpu::BindGroup {
    let [nodes, keys, joints, scratch] = shared;
    let buffers = [nodes, keys, joints, playback, scratch, palette, time];
    device.create_bind_group(&gpu::BindGroupDescriptor {
        label: Some("Crowd pose resources"),
        layout: &pipeline.get_bind_group_layout(0),
        entries: &std::array::from_fn::<_, 7, _>(|i| gpu::BindGroupEntry {
            binding: i as u32,
            resource: buffers[i].as_entire_binding(),
        }),
    })
}
impl Crowd {
    fn bind_clocks(&self, device: &gpu::Device, clocks: &gpu::Buffer) -> gpu::BindGroup {
        pose_group(
            device,
            &self.pipeline,
            &self.shared,
            clocks,
            &self.palette,
            &self.time,
        )
    }

    /// Upload the selected skin and its ancestor tracks once. On a device
    /// without the required limits, use Model::sample as a CPU fallback.
    pub fn new(
        device: &gpu::Device,
        model: &Model,
        skin: usize,
        playback: &[Playback],
    ) -> Result<Self, String> {
        if playback.is_empty() || !playback.iter().all(|p| p.valid()) {
            return Err("expected a nonempty list of finite actor clocks".into());
        }
        let clip = Clip::pack(model, skin)?;
        let stats = clip
            .sizes(playback.len(), &device.limits())
            .ok_or("crowd exceeds compute or storage limits")?;
        let upload = |label, contents, usage| {
            device.create_buffer_init(&gpu::util::BufferInitDescriptor {
                label: Some(label),
                contents,
                usage: Usage::STORAGE | usage,
            })
        };
        let nodes = upload(
            "Crowd hierarchy",
            bytemuck::cast_slice(&clip.nodes),
            Usage::empty(),
        );
        let keys = upload(
            "Crowd tracks",
            bytemuck::cast_slice(&clip.keys),
            Usage::empty(),
        );
        let joints = upload(
            "Crowd joints",
            bytemuck::cast_slice(&clip.joints),
            Usage::empty(),
        );
        let playback = upload(
            "Crowd clocks",
            bytemuck::cast_slice(playback),
            Usage::COPY_DST,
        );
        let allocate = |label, size, usage| {
            device.create_buffer(&gpu::BufferDescriptor {
                label: Some(label),
                usage,
                size,
                mapped_at_creation: false,
            })
        };
        let scratch = allocate("Crowd world matrices", stats.scratch_bytes, Usage::STORAGE);
        let palette = allocate(
            "Crowd palettes",
            stats.palette_bytes,
            Usage::STORAGE | Usage::COPY_SRC,
        );
        let time = allocate("Crowd time", 48, Usage::UNIFORM | Usage::COPY_DST);
        let pipeline = device.create_compute_pipeline(&gpu::ComputePipelineDescriptor {
            label: Some("Crowd animation"),
            layout: None,
            module: &device.create_shader_module(gpu::include_wgsl!("crowd.wgsl")),
            entry_point: Some("animate"),
            compilation_options: Default::default(),
            cache: None,
        });
        let shared = [nodes, keys, joints, scratch];
        let group = pose_group(device, &pipeline, &shared, &playback, &palette, &time);
        Ok(Self {
            shared,
            stats,
            durations: clip.durations,
            playback,
            time,
            palette,
            group,
            pipeline,
        })
    }

    pub fn stats(&self) -> CrowdStats {
        self.stats
    }

    /// Change one slot, writing eight bytes. Submit any preceding frame first.
    pub fn set_playback(
        &self,
        queue: &gpu::Queue,
        actor: u32,
        playback: Playback,
    ) -> Result<(), String> {
        if actor >= self.stats.actors || !playback.valid() {
            return Err("invalid crowd slot or clock".into());
        }
        queue.write_buffer(
            &self.playback,
            u64::from(actor) * size_of::<Playback>() as u64,
            bytemuck::bytes_of(&playback),
        );
        Ok(())
    }

    /// Write 16 bytes and record one dispatch. Submit before sampling the next
    /// time on this crowd. Keep the host time near zero to retain f32 precision.
    pub fn sample(
        &self,
        queue: &gpu::Queue,
        encoder: &mut gpu::CommandEncoder,
        seconds: f32,
    ) -> Result<(), String> {
        self.sample_mixer(queue, encoder, &AnimationMixer::default(), seconds)
    }

    /// Record one dispatch for a named action or a two-action fade.
    /// Uploads 16 bytes for a single action, 48 bytes during a transition.
    pub fn sample_mixer(
        &self,
        queue: &gpu::Queue,
        encoder: &mut gpu::CommandEncoder,
        mixer: &AnimationMixer,
        seconds: f32,
    ) -> Result<(), String> {
        let (data, len) = mixer.timing(&self.durations, self.stats.nodes, seconds)?;
        self.sample_selected(queue, encoder, &data[..len], None);
        Ok(())
    }
    fn sample_selected(
        &self,
        queue: &gpu::Queue,
        encoder: &mut gpu::CommandEncoder,
        timing: &[u32],
        selection: Option<&Visibility>,
    ) {
        queue.write_buffer(&self.time, 0, bytemuck::cast_slice(timing));
        let mut pass = encoder.begin_compute_pass(&gpu::ComputePassDescriptor {
            label: Some("Crowd poses"),
            timestamp_writes: None,
        });
        pass.set_pipeline(&self.pipeline);
        if let Some(visible) = selection {
            pass.set_bind_group(0, &visible.animate, &[]);
            pass.dispatch_workgroups_indirect(&visible.commands, 20);
        } else {
            pass.set_bind_group(0, &self.group, &[]);
            pass.dispatch_workgroups(self.stats.actors.div_ceil(LANES), 1, 1);
        }
    }

    /// Storage and COPY_SRC buffer of column-major world times inverse-bind
    /// matrices. Index with actor * stats().joints + joint. Placement in the
    /// crowd is a separate transform applied after deformation.
    pub fn palettes(&self) -> &gpu::Buffer {
        &self.palette
    }
}

#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable)]
struct RestVertex {
    skin: crate::mesh::SkinVertex,
    base_color: [f32; 4],
}

/// An optional single-draw consumer of Crowd palettes. Combines the skin's
/// primitives into one opaque, vertex-lit batch, retaining base color factors
/// and placement tints. Textures, rigid parts and other skins are omitted.
/// For custom shading, create a Crowd and bind its palettes directly.
pub struct CrowdBatch {
    animation: Crowd,
    pipeline: gpu::RenderPipeline,
    group: gpu::BindGroup,
    view: gpu::Buffer,
    vertices: gpu::Buffer,
    indices: gpu::Buffer,
    instances: gpu::Buffer,
}

impl CrowdBatch {
    /// Draw on a single-sampled target with a Depth32Float attachment cleared
    /// to 1. Supply one transform per clock. The initial view is identity.
    pub fn new(
        device: &gpu::Device,
        model: &Model,
        skin: usize,
        playback: &[Playback],
        instances: &[crate::Instance],
        format: gpu::TextureFormat,
    ) -> Result<Self, String> {
        Self::with_samples(device, model, skin, playback, instances, format, 1)
    }

    fn with_samples(
        device: &gpu::Device,
        model: &Model,
        skin: usize,
        playback: &[Playback],
        instances: &[crate::Instance],
        format: gpu::TextureFormat,
        samples: u32,
    ) -> Result<Self, String> {
        let limits = device.limits();
        if instances.len() != playback.len()
            || instances
                .iter()
                .any(|i| !Mat4::from_cols_array(&i.matrix).is_finite())
        {
            return Err("expected one finite placement per clock".into());
        }
        if limits.max_vertex_buffers < 2
            || limits.max_vertex_attributes < 10
            || limits.max_vertex_buffer_array_stride < 68
            || limits.max_uniform_buffer_binding_size < 176
            || size_of_val(instances) as u64 > limits.max_buffer_size
        {
            return Err("crowd placement or vertex layout exceeds device limits".into());
        }
        let mut vertices = Vec::new();
        let mut indices = Vec::new();
        for (i, mesh) in model.meshes().iter().enumerate() {
            let Some((index, bind)) = model.skin_binding(i) else {
                continue;
            };
            if index != skin {
                continue;
            }
            let base = vertices.len() as u32;
            if (vertices.len() + bind.len()) as u64
                > limits.max_buffer_size / (size_of::<RestVertex>() as u64)
                || (indices.len() + mesh.indices.len()) as u64 > limits.max_buffer_size / 4
                || vertices.len() + bind.len() > u32::MAX as usize
                || indices.len() + mesh.indices.len() > u32::MAX as usize
            {
                return Err("crowd mesh exceeds device limits".into());
            }
            vertices.extend(bind.iter().map(|v| RestVertex {
                skin: crate::mesh::SkinVertex {
                    position: v.position.to_array(),
                    normal: v.normal.to_array(),
                    joints: v.joints,
                    weights: v.weights,
                },
                base_color: mesh.material.base_color,
            }));
            indices.extend(mesh.indices.iter().map(|&i| base + i));
        }
        if indices.is_empty() {
            return Err("expected a skin with triangle geometry".into());
        }
        let animation = Crowd::new(device, model, skin, playback)?;
        let upload = |label, contents, usage| {
            device.create_buffer_init(&gpu::util::BufferInitDescriptor {
                label: Some(label),
                contents,
                usage,
            })
        };
        let vertices = upload(
            "Crowd rest vertices",
            bytemuck::cast_slice(&vertices),
            Usage::VERTEX,
        );
        let indices = upload(
            "Crowd indices",
            bytemuck::cast_slice(&indices),
            Usage::INDEX,
        );
        let instances = upload(
            "Crowd placements",
            bytemuck::cast_slice(instances),
            Usage::VERTEX | Usage::COPY_DST | Usage::STORAGE,
        );
        let mut params = [0_u32; 44];
        params[..16].copy_from_slice(&Mat4::IDENTITY.to_cols_array().map(f32::to_bits));
        params[16] = animation.stats.joints;
        params[17] = u32::from(format.is_srgb() || format == gpu::TextureFormat::Rgba16Float);
        params[20..36].copy_from_slice(&Mat4::IDENTITY.to_cols_array().map(f32::to_bits));
        let view = upload(
            "Crowd view",
            bytemuck::cast_slice(&params),
            Usage::UNIFORM | Usage::COPY_DST,
        );
        let module = device.create_shader_module(gpu::include_wgsl!("crowd_draw.wgsl"));
        let pipeline=device.create_render_pipeline(&gpu::RenderPipelineDescriptor {
            label: Some("Crowd draw"),
            layout: None,
            vertex:gpu::VertexState{
                module:&module,
                entry_point:Some("deform"),
                compilation_options:Default::default(),
                buffers:&[Some(gpu::VertexBufferLayout{
                    array_stride:size_of::<RestVertex>() as u64,
                    step_mode:gpu::VertexStepMode::Vertex,
                    attributes:&gpu::vertex_attr_array![0=>Float32x3,1=>Float32x3,2=>Uint16x4,3=>Float32x4,4=>Float32x4],
                }),Some(gpu::VertexBufferLayout{
                    array_stride:size_of::<crate::Instance>() as u64,
                    step_mode:gpu::VertexStepMode::Instance,
                    attributes:&gpu::vertex_attr_array![5=>Float32x4,6=>Float32x4,7=>Float32x4,8=>Float32x4,9=>Unorm8x4],
                })],
            },
            primitive: Default::default(),
            depth_stencil:Some(gpu::DepthStencilState{
                format:gpu::TextureFormat::Depth32Float,
                depth_write_enabled:Some(true), depth_compare:Some(gpu::CompareFunction::Less),
                stencil:Default::default(),bias:Default::default(),
            }),
            multisample: gpu::MultisampleState {count:samples,..Default::default()},
            fragment:Some(gpu::FragmentState{
                module:&module,entry_point:Some("color"),compilation_options:Default::default(),
                targets:&[Some(gpu::ColorTargetState::from(format))],
            }),
            multiview_mask:None, cache:None,
        });
        let group = device.create_bind_group(&gpu::BindGroupDescriptor {
            label: Some("Crowd skinning"),
            layout: &pipeline.get_bind_group_layout(0),
            entries: &[
                gpu::BindGroupEntry {
                    binding: 0,
                    resource: animation.palettes().as_entire_binding(),
                },
                gpu::BindGroupEntry {
                    binding: 1,
                    resource: view.as_entire_binding(),
                },
            ],
        });
        Ok(Self {
            animation,
            pipeline,
            group,
            view,
            vertices,
            indices,
            instances,
        })
    }

    pub fn animation(&self) -> &Crowd {
        &self.animation
    }

    pub fn set_view_projection(&self, queue: &gpu::Queue, clip: Mat4) -> Result<(), String> {
        if !clip.is_finite() {
            return Err("invalid crowd camera".into());
        }
        queue.write_buffer(&self.view, 0, bytemuck::cast_slice(&clip.to_cols_array()));
        Ok(())
    }

    pub fn set_instance(
        &self,
        queue: &gpu::Queue,
        actor: u32,
        instance: &crate::Instance,
    ) -> Result<(), String> {
        if actor >= self.animation.stats.actors
            || !Mat4::from_cols_array(&instance.matrix).is_finite()
        {
            return Err("invalid crowd slot or transform".into());
        }
        queue.write_buffer(
            &self.instances,
            u64::from(actor) * size_of::<crate::Instance>() as u64,
            bytemuck::bytes_of(instance),
        );
        Ok(())
    }

    /// Call animation().sample() before beginning this pass. All actors draw
    /// at full detail. Sampling and drawing use the same palette buffer.
    pub fn draw(&self, pass: &mut gpu::RenderPass<'_>) {
        self.draw_selected(pass, None)
    }
    fn draw_selected(&self, pass: &mut gpu::RenderPass<'_>, selection: Option<&Visibility>) {
        pass.set_pipeline(&self.pipeline);
        pass.set_bind_group(0, &self.group, &[]);
        pass.set_vertex_buffer(0, self.vertices.slice(..));
        pass.set_index_buffer(self.indices.slice(..), gpu::IndexFormat::Uint32);
        if let Some(visible) = selection {
            pass.set_vertex_buffer(1, visible.placements.slice(..));
            pass.draw_indexed_indirect(&visible.commands, 0);
            return;
        }
        pass.set_vertex_buffer(1, self.instances.slice(..));
        pass.draw_indexed(
            0..(self.indices.size() / 4) as u32,
            0,
            0..self.animation.stats.actors,
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn packing_and_device_limits() {
        assert_eq!(size_of::<Node>(), 96);
        assert_eq!(size_of::<Joint>(), 80);
        assert_eq!(size_of::<Key>(), 20);
        let model = Model::from_glb(include_bytes!("../examples/data/reef.glb")).unwrap();
        assert!(Clip::pack(&model, 1).is_err());
        let clip = Clip::pack(&model, 0).unwrap();
        let mut limits = gpu::Limits::default();
        assert!(clip.sizes(0, &limits).is_none());
        assert_eq!(
            clip.sizes(10_000, &limits).unwrap().palette_bytes,
            3_200_000
        );
        limits.max_compute_workgroups_per_dimension = 1;
        assert!(clip.sizes(65, &limits).is_none());
        assert!(clip.sizes(64, &limits).is_some());
        limits.max_storage_buffer_binding_size = 64 * 5 * 64 - 1;
        assert!(clip.sizes(64, &limits).is_none());
        assert!(
            clip.sizes(1, &gpu::Limits::downlevel_webgl2_defaults())
                .is_none()
        );
        assert!(
            !Playback {
                offset: f32::NAN,
                ..Default::default()
            }
            .valid()
        );
    }

    #[test]
    fn step_and_constant_track_offsets() {
        let mut keys = Vec::new();
        assert_eq!(
            channel(&mut keys, Channel::Constant([0.; 4]), |v| v),
            [0, 1]
        );
        let k = Channel::Keys {
            times: &[0., 1.],
            values: &[[1.; 4], [2.; 4]],
            step: true,
        };
        assert_eq!(channel(&mut keys, k, |v| v), [1, 0x80000002]);
        assert_eq!(keys.last().unwrap().value, [2.; 4]);
    }
}
