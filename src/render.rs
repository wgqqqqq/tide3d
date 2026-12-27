#[path = "cull.rs"]
mod cull;
use super::{Instance, Mat4, Vec3};
use wgpu as gpu;

/// One single-sampled RGBA8Unorm or BGRA8Unorm render target from the host.
pub struct Frame<'a> {
    pub device: &'a gpu::Device,
    pub queue: &'a gpu::Queue,
    pub target: &'a gpu::TextureView,
    pub format: gpu::TextureFormat,
    pub size: (u32, u32),
    pub encoder: &'a mut gpu::CommandEncoder,
}

/// Right-handed orthographic camera with +Y up. The view expands on narrow
/// screens to keep both minimum extents visible.
#[derive(Clone, Copy, Debug)]
pub struct Camera {
    pub eye: Vec3,
    pub target: Vec3,
    pub half_width: f32,
    pub half_height: f32,
    pub near: f32,
    pub far: f32,
}
impl Camera {
    pub fn view_projection(&self, aspect: f32) -> Mat4 {
        let h = self.half_height.max(self.half_width / aspect);
        let w = h * aspect;
        Mat4::orthographic_rh(-w, w, -h, h, self.near, self.far)
            * Mat4::look_at_rh(self.eye, self.target, Vec3::Y)
    }
}

const FINISH: &str = "fn finish_color(s: Surface, sun: f32, base: vec3f) -> vec3f { return base; }";

const DEPTH: gpu::TextureFormat = gpu::TextureFormat::Depth32Float;
const SAMPLES: u32 = 4;
type Size = (u32, u32);
fn attachment(
    device: &gpu::Device,
    (width, height): Size,
    format: gpu::TextureFormat,
    samples: u32,
) -> gpu::TextureView {
    let mut usage = gpu::TextureUsages::RENDER_ATTACHMENT;
    if samples == 1 {
        usage |= gpu::TextureUsages::TEXTURE_BINDING;
    }
    device
        .create_texture(&gpu::TextureDescriptor {
            label: None,
            size: gpu::Extent3d {
                width,
                height,
                depth_or_array_layers: 1,
            },
            mip_level_count: 1,
            sample_count: samples,
            dimension: gpu::TextureDimension::D2,
            format,
            usage,
            view_formats: &[],
        })
        .create_view(&Default::default())
}

fn pipeline(
    device: &gpu::Device,
    shader: &gpu::ShaderModule,
    format: Option<gpu::TextureFormat>,
) -> gpu::RenderPipeline {
    let attributes =
        gpu::vertex_attr_array![0=>Float32x4,1=>Float32x4,2=>Float32x4,3=>Float32x4,4=>Unorm8x4];
    let targets = [format.map(gpu::ColorTargetState::from)];
    device.create_render_pipeline(&gpu::RenderPipelineDescriptor {
        label: None,
        layout: None,
        vertex: gpu::VertexState {
            module: shader,
            entry_point: Some(if format.is_some() { "camera" } else { "lamp" }),
            compilation_options: Default::default(),
            buffers: &[Some(gpu::VertexBufferLayout {
                array_stride: size_of::<Instance>() as u64,
                step_mode: gpu::VertexStepMode::Instance,
                attributes: &attributes,
            })],
        },
        primitive: gpu::PrimitiveState {
            cull_mode: Some(gpu::Face::Back),
            ..Default::default()
        },
        depth_stencil: Some(gpu::DepthStencilState {
            format: DEPTH,
            depth_write_enabled: Some(true),
            depth_compare: Some(gpu::CompareFunction::Less),
            stencil: Default::default(),
            bias: Default::default(),
        }),
        multisample: gpu::MultisampleState {
            count: if format.is_some() { SAMPLES } else { 1 },
            ..Default::default()
        },
        fragment: format.map(|_| gpu::FragmentState {
            module: shader,
            entry_point: Some("paint"),
            compilation_options: Default::default(),
            targets: &targets,
        }),
        multiview_mask: None,
        cache: None,
    })
}
struct FrameResources {
    size: Size,
    format: gpu::TextureFormat,
    color: gpu::TextureView,
    depth: gpu::TextureView,
    pipeline: gpu::RenderPipeline,
    bindings: gpu::BindGroup,
}
/// One renderer per view. The host submits the encoder after each draw.
pub struct Renderer {
    previous: Vec<Instance>,
    culling: Option<cull::Culler>,
    instances: gpu::Buffer,
    cameras: gpu::Buffer,
    shader: gpu::ShaderModule,
    shadow: gpu::TextureView,
    light: gpu::RenderPipeline,
    light_bindings: gpu::BindGroup,
    frame: Option<FrameResources>,
}
impl Renderer {
    pub fn new(device: &gpu::Device) -> Self {
        Self::with_finish(device, FINISH)
    }
    /// Provide a WGSL finish_color(Surface, f32, vec3f) -> vec3f function
    /// to customize the final color. The second parameter is sun visibility.
    pub fn with_finish(device: &gpu::Device, finish: &str) -> Self {
        let instances = instance_buffer(device, 1);
        let cameras = device.create_buffer(&gpu::BufferDescriptor {
            label: Some("cameras"),
            size: 128,
            usage: gpu::BufferUsages::UNIFORM | gpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        let shader = device.create_shader_module(gpu::ShaderModuleDescriptor {
            label: Some("Tide3D boxes"),
            source: gpu::ShaderSource::Wgsl(
                format!("{}\n{}", include_str!("boxes.wgsl"), finish).into(),
            ),
        });
        let shadow = attachment(device, (2048, 2048), DEPTH, 1);
        let light = pipeline(device, &shader, None);
        let light_bindings = device.create_bind_group(&gpu::BindGroupDescriptor {
            label: None,
            layout: &light.get_bind_group_layout(0),
            entries: &[gpu::BindGroupEntry {
                binding: 0,
                resource: cameras.as_entire_binding(),
            }],
        });
        Self {
            previous: Vec::new(),
            culling: None,
            instances,
            cameras,
            shader,
            shadow,
            light,
            light_bindings,
            frame: None,
        }
    }
    /// Cull the main and shadow passes against their own frusta, retaining
    /// the original instance order. Returns the effective mode. If
    /// the current or a future allocation exceeds storage or dispatch limits,
    /// the renderer keeps drawing directly. Call again to opt back in.
    pub fn set_gpu_culling(&mut self, device: &gpu::Device, enabled: bool) -> bool {
        if !enabled || !self.instances.usage().contains(gpu::BufferUsages::STORAGE) {
            self.culling = None;
        } else if self.culling.is_none() {
            self.culling = Some(cull::Culler::new(device, &self.instances, &self.cameras));
        }
        self.gpu_culling()
    }

    pub fn gpu_culling(&self) -> bool {
        self.culling.is_some()
    }

    /// Record a diagnostic copy immediately after a nonzero-sized draw.
    /// The destination must have COPY_DST usage and at least four bytes.
    /// Direct draws return false and leave the destination untouched.
    pub fn copy_visible_count(&self, encoder: &mut gpu::CommandEncoder, dst: &gpu::Buffer) -> bool {
        if let Some(culler) = &self.culling {
            culler.copy_count(encoder, dst, false);
            true
        } else {
            false
        }
    }

    /// Like copy_visible_count, with a second u32 for the light frustum.
    /// Provide at least eight bytes of COPY_DST storage.
    pub fn copy_draw_counts(&self, encoder: &mut gpu::CommandEncoder, dst: &gpu::Buffer) -> bool {
        if let Some(culler) = &self.culling {
            culler.copy_count(encoder, dst, false);
            culler.copy_count(encoder, dst, true);
            true
        } else {
            false
        }
    }

    /// Upload only the changed contiguous span, returning its size in bytes.
    /// An unchanged batch or removal of the last instances needs no writes.
    pub fn sync(&mut self, device: &gpu::Device, queue: &gpu::Queue, batch: &[Instance]) -> usize {
        let bytes = std::mem::size_of_val(batch);
        if bytes as u64 > self.instances.size() {
            self.instances = instance_buffer(device, batch.len().next_power_of_two());
            if let Some(culler) = &mut self.culling {
                if self.instances.usage().contains(gpu::BufferUsages::STORAGE) {
                    culler.rebind(device, &self.instances, &self.cameras);
                } else {
                    self.culling = None;
                }
            }
            self.previous.clear();
        }
        let span = changed_span(&self.previous, batch);
        let payload = bytemuck::cast_slice(&batch[span.clone()]);
        if !payload.is_empty() {
            queue.write_buffer(
                &self.instances,
                (span.start * size_of::<Instance>()) as u64,
                payload,
            );
        }
        if self.previous.len() == batch.len() {
            self.previous[span.clone()].copy_from_slice(&batch[span]);
        } else {
            self.previous.clear();
            self.previous.extend_from_slice(batch);
        }
        payload.len()
    }

    fn resize(&mut self, device: &gpu::Device, size: Size, format: gpu::TextureFormat) {
        let color = attachment(device, size, format, SAMPLES);
        let depth = attachment(device, size, DEPTH, SAMPLES);
        if let Some(frame) = self.frame.as_mut().filter(|f| f.format == format) {
            frame.color = color;
            frame.depth = depth;
            frame.size = size;
            return;
        }
        let pipeline = pipeline(device, &self.shader, Some(format));
        let sampler = device.create_sampler(&gpu::SamplerDescriptor {
            compare: Some(gpu::CompareFunction::LessEqual),
            min_filter: gpu::FilterMode::Linear,
            mag_filter: gpu::FilterMode::Linear,
            ..Default::default()
        });
        let bindings = device.create_bind_group(&gpu::BindGroupDescriptor {
            label: None,
            layout: &pipeline.get_bind_group_layout(0),
            entries: &[
                gpu::BindGroupEntry {
                    binding: 0,
                    resource: self.cameras.as_entire_binding(),
                },
                gpu::BindGroupEntry {
                    binding: 1,
                    resource: gpu::BindingResource::TextureView(&self.shadow),
                },
                gpu::BindGroupEntry {
                    binding: 2,
                    resource: gpu::BindingResource::Sampler(&sampler),
                },
            ],
        });
        self.frame = Some(FrameResources {
            size,
            format,
            color,
            depth,
            pipeline,
            bindings,
        });
    }
    /// One light pass and one color pass. The caller controls presentation.
    pub fn draw(&mut self, frame: Frame<'_>, camera: &Camera) {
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
        if self
            .frame
            .as_ref()
            .is_none_or(|f| f.size != size || f.format != format)
        {
            self.resize(device, size, format);
        }
        let view = camera.view_projection(size.0 as f32 / size.1 as f32);
        let light = Mat4::orthographic_rh(-16., 16., -16., 16., 0.1, 100.)
            * Mat4::look_at_rh(Vec3::new(-21., 33., 12.), Vec3::ZERO, Vec3::Y);
        queue.write_buffer(
            &self.cameras,
            0,
            bytemuck::cast_slice(&[view.to_cols_array(), light.to_cols_array()]),
        );
        if let Some(culler) = &self.culling {
            culler.encode(encoder, queue, self.previous.len() as u32);
        }
        let frame = self.frame.as_ref().unwrap();
        let colors = [Some(gpu::RenderPassColorAttachment {
            view: &frame.color,
            resolve_target: Some(target),
            depth_slice: None,
            ops: gpu::Operations {
                load: gpu::LoadOp::Clear(gpu::Color::BLACK),
                store: gpu::StoreOp::Discard,
            },
        })];
        for (pipeline, bindings, depth, color_attachments) in [
            (&self.light, &self.light_bindings, &self.shadow, &[][..]),
            (&frame.pipeline, &frame.bindings, &frame.depth, &colors[..]),
        ] {
            let mut pass = encoder.begin_render_pass(&gpu::RenderPassDescriptor {
                color_attachments,
                depth_stencil_attachment: Some(gpu::RenderPassDepthStencilAttachment {
                    view: depth,
                    depth_ops: Some(gpu::Operations {
                        load: gpu::LoadOp::Clear(1.),
                        store: gpu::StoreOp::Store,
                    }),
                    stencil_ops: None,
                }),
                ..Default::default()
            });
            pass.set_pipeline(pipeline);
            pass.set_bind_group(0, bindings, &[]);
            if let Some(culler) = &self.culling {
                culler.draw(&mut pass, color_attachments.is_empty());
            } else {
                pass.set_vertex_buffer(0, self.instances.slice(..));
                pass.draw(0..36, 0..self.previous.len() as u32);
            }
        }
    }
}

fn instance_buffer(device: &gpu::Device, capacity: usize) -> gpu::Buffer {
    let size = (capacity * size_of::<Instance>()) as u64;
    let mut usage = gpu::BufferUsages::VERTEX | gpu::BufferUsages::COPY_DST;
    if cull::can_store(device, size) {
        usage |= gpu::BufferUsages::STORAGE;
    }
    device.create_buffer(&gpu::BufferDescriptor {
        label: Some("box instances"),
        size,
        usage,
        mapped_at_creation: false,
    })
}

fn changed_span(old: &[Instance], new: &[Instance]) -> std::ops::Range<usize> {
    let start = old.iter().zip(new).take_while(|(a, b)| a == b).count();
    let mut end = new.len();
    if old.len() == new.len() {
        while end > start && old[end - 1] == new[end - 1] {
            end -= 1;
        }
    }
    start..end
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn dirty_ranges_are_minimal() {
        let a = Instance {
            matrix: Mat4::IDENTITY.to_cols_array(),
            color: [0; 4],
        };
        let b = Instance {
            color: [255; 4],
            ..a
        };
        assert_eq!(changed_span(&[a, a, a], &[a, b, a]), 1..2);
        assert_eq!(changed_span(&[a, a], &[a, a]), 2..2);
        assert_eq!(changed_span(&[a], &[a, a]), 1..2);
        assert_eq!(changed_span(&[a, b], &[a]), 1..1);
        assert_eq!(changed_span(&[a], &[]), 0..0);
    }
}
