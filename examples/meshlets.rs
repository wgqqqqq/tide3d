//! cargo run --release --locked --example meshlets -- --reef
//! Replace --reef with --sponza after running python3 tools/architecture.py.
use gpu::util::DeviceExt;
use serde_json::{Value, json};
use std::{fs, sync::mpsc, time::Instant};
use tide3d::{
    Mat4, PerspectiveCamera, Quat, Vec3,
    meshlets::{GpuMeshlets, Meshlets, frustum_planes},
    wgpu as gpu,
};
use tide3d_gltf::Model;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const WIDTH: u32 = 1280;
const HEIGHT: u32 = 720;
const DEPTH_BYTES: u64 = WIDTH as u64 * HEIGHT as u64 * 4;
const FORMAT: gpu::TextureFormat = gpu::TextureFormat::Depth32Float;
const WARMUP: usize = 4;
const FRAMES: usize = 36;

struct Bench {
    device: gpu::Device,
    queue: gpu::Queue,
    pipeline: gpu::RenderPipeline,
    group: gpu::BindGroup,
    depth: gpu::Texture,
    target: gpu::TextureView,
    camera: gpu::Buffer,
    vertices: gpu::Buffer,
    baseline: gpu::Buffer,
    selected: GpuMeshlets,
}

impl Bench {
    fn new(
        device: gpu::Device,
        queue: gpu::Queue,
        source: &Meshlets,
        original: &[u32],
    ) -> Result<Self> {
        let selected =
            GpuMeshlets::new(&device, source).ok_or("unsupported meshlet device or stream")?;
        let vertices = device.create_buffer_init(&gpu::util::BufferInitDescriptor {
            label: Some("Baked positions"),
            contents: bytemuck::cast_slice(source.positions()),
            usage: gpu::BufferUsages::VERTEX,
        });
        let baseline = device.create_buffer_init(&gpu::util::BufferInitDescriptor {
            label: Some("Original triangle order"),
            contents: bytemuck::cast_slice(original),
            usage: gpu::BufferUsages::INDEX,
        });
        let camera = device.create_buffer(&gpu::BufferDescriptor {
            label: Some("World to clip"),
            size: 64,
            mapped_at_creation: false,
            usage: gpu::BufferUsages::UNIFORM | gpu::BufferUsages::COPY_DST,
        });
        let depth = device.create_texture(&gpu::TextureDescriptor {
            label: Some("Reference depth"),
            dimension: gpu::TextureDimension::D2,
            size: gpu::Extent3d {
                width: WIDTH,
                height: HEIGHT,
                depth_or_array_layers: 1,
            },
            format: FORMAT,
            mip_level_count: 1,
            sample_count: 1,
            view_formats: &[],
            usage: gpu::TextureUsages::RENDER_ATTACHMENT | gpu::TextureUsages::COPY_SRC,
        });
        let target = depth.create_view(&Default::default());
        let shader = device.create_shader_module(gpu::ShaderModuleDescriptor {
            label: Some("Static positions"),
            source: gpu::ShaderSource::Wgsl(
                "
@group(0) @binding(0) var<uniform> clip:mat4x4f;
@vertex fn project(@location(0) p:vec3f) -> @builtin(position) vec4f {
    return clip * vec4f(p,1.);
}"
                .into(),
            ),
        });
        let pipeline = device.create_render_pipeline(&gpu::RenderPipelineDescriptor {
            label: Some("Single-sample depth"),
            layout: None,
            vertex: gpu::VertexState {
                module: &shader,
                entry_point: Some("project"),
                compilation_options: Default::default(),
                buffers: &[Some(gpu::VertexBufferLayout {
                    array_stride: 12,
                    step_mode: gpu::VertexStepMode::Vertex,
                    attributes: &gpu::vertex_attr_array![0=>Float32x3],
                })],
            },
            primitive: Default::default(),
            multisample: Default::default(),
            fragment: None,
            depth_stencil: Some(gpu::DepthStencilState {
                format: FORMAT,
                depth_write_enabled: Some(true),
                depth_compare: Some(gpu::CompareFunction::Less),
                stencil: Default::default(),
                bias: Default::default(),
            }),
            multiview_mask: None,
            cache: None,
        });
        let group = device.create_bind_group(&gpu::BindGroupDescriptor {
            label: Some("Camera"),
            layout: &pipeline.get_bind_group_layout(0),
            entries: &[gpu::BindGroupEntry {
                binding: 0,
                resource: camera.as_entire_binding(),
            }],
        });
        Ok(Self {
            device,
            queue,
            pipeline,
            group,
            depth,
            target,
            camera,
            vertices,
            baseline,
            selected,
        })
    }
    fn encode(&self, clip: Mat4, cull: bool) -> gpu::CommandEncoder {
        let mut encoder = self.device.create_command_encoder(&Default::default());
        self.queue
            .write_buffer(&self.camera, 0, bytemuck::bytes_of(&clip.to_cols_array()));
        if cull {
            self.selected.select(&self.queue, &mut encoder, clip);
        }
        let mut pass = encoder.begin_render_pass(&gpu::RenderPassDescriptor {
            label: Some("Depth comparison"),
            color_attachments: &[],
            depth_stencil_attachment: Some(gpu::RenderPassDepthStencilAttachment {
                view: &self.target,
                stencil_ops: None,
                depth_ops: Some(gpu::Operations {
                    load: gpu::LoadOp::Clear(1.),
                    store: gpu::StoreOp::Store,
                }),
            }),
            ..Default::default()
        });
        pass.set_pipeline(&self.pipeline);
        pass.set_bind_group(0, &self.group, &[]);
        pass.set_vertex_buffer(0, self.vertices.slice(..));
        if cull {
            self.selected.draw(&mut pass);
        } else {
            pass.set_index_buffer(self.baseline.slice(..), gpu::IndexFormat::Uint32);
            pass.draw_indexed(0..(self.baseline.size() / 4) as u32, 0, 0..1);
        }
        drop(pass);
        encoder
    }

    // Read all output indices and the rendered depth outside the timed loop.
    fn capture(&self, clip: Mat4, cull: bool) -> Result<(Vec<u32>, Vec<u32>)> {
        let mut encoder = self.encode(clip, cull);
        let offset = if cull {
            self.selected.readback_bytes()
        } else {
            0
        };
        let staging = self.device.create_buffer(&gpu::BufferDescriptor {
            label: Some("Meshlet verification"),
            size: offset + DEPTH_BYTES,
            usage: gpu::BufferUsages::MAP_READ | gpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        if cull {
            self.selected.copy_result(&mut encoder, &staging);
        }
        encoder.copy_texture_to_buffer(
            gpu::TexelCopyTextureInfo {
                aspect: gpu::TextureAspect::DepthOnly,
                ..self.depth.as_image_copy()
            },
            gpu::TexelCopyBufferInfo {
                buffer: &staging,
                layout: gpu::TexelCopyBufferLayout {
                    offset,
                    bytes_per_row: Some(4 * WIDTH),
                    rows_per_image: None,
                },
            },
            self.depth.size(),
        );
        self.queue.submit([encoder.finish()]);
        let (tx, rx) = mpsc::channel();
        let data = staging.slice(..);
        data.map_async(gpu::MapMode::Read, move |r| tx.send(r).unwrap());
        self.device.poll(gpu::PollType::wait_indefinitely())?;
        rx.recv()??;
        let mapped = data.get_mapped_range()?;
        let words: &[u32] = bytemuck::cast_slice(&mapped);
        let (args, depth) = words.split_at(offset as usize / 4);
        let indices = if cull {
            assert_eq!(&args[1..5], &[1, 0, 0, 0]);
            args[5..5 + args[0] as usize].to_vec()
        } else {
            vec![]
        };
        Ok((indices, depth.to_vec()))
    }

    fn verify(&self, source: &Meshlets, clip: Mat4, empty: bool) -> Result<Value> {
        let (_, reference) = self.capture(clip, false)?;
        let (mut indices, depth) = self.capture(clip, true)?;
        let changed = depth.iter().zip(&reference).filter(|(a, b)| a != b).count();
        let written = depth.iter().filter(|&&v| v != 1f32.to_bits()).count();
        assert_eq!(changed, 0, "meshlet and original depth samples differ");
        assert_eq!(written == 0, empty);
        let mut cpu = Vec::new();
        source.select(clip, &mut cpu);
        assert_eq!(cpu.len(), indices.len(), "GPU and CPU index counts differ");
        assert_eq!(cpu.is_empty(), empty);
        // Dispatch order is unspecified. Preserve winding and multiplicity.
        cpu.as_chunks_mut::<3>().0.sort_unstable();
        indices.as_chunks_mut::<3>().0.sort_unstable();
        assert!(cpu == indices, "compacted triangle multisets differ");
        let planes = frustum_planes(clip);
        let visible = source
            .clusters()
            .iter()
            .filter(|c| c.visible(&planes))
            .count();
        Ok(
            json!({"visible_meshlets":visible,"indices":indices.len(),"triangles":indices.len()/3,
            "covered_pixels":written,"depth_mismatches":changed,"cpu_triangles_match":true}),
        )
    }

    fn measure(&self, sponza: bool) -> Result<Value> {
        let mut times: [Vec<f64>; 2] = Default::default();
        for i in 0..WARMUP + FRAMES {
            let t = i.saturating_sub(WARMUP) as f32 / (FRAMES - 1) as f32;
            let clip = matrix(traversal(sponza, t));
            for mode in [i % 2, 1 - i % 2] {
                let start = Instant::now();
                let encoder = self.encode(clip, mode == 1);
                self.queue.submit([encoder.finish()]);
                self.device.poll(gpu::PollType::wait_indefinitely())?;
                if i >= WARMUP {
                    times[mode].push(start.elapsed().as_secs_f64() * 1000.);
                }
            }
        }
        let [direct, selected] = times.map(|samples| {
            let mut sorted = samples.clone();
            sorted.sort_unstable_by(f64::total_cmp);
            let p = |q: usize| sorted[(q * FRAMES).div_ceil(100) - 1];
            json!({"p50":p(50),"p95":p(95),"samples":samples})
        });
        Ok(json!({"frames":FRAMES,"warmup":WARMUP,"direct":direct,"meshlets":selected}))
    }
}

fn matrix(camera: PerspectiveCamera) -> Mat4 {
    camera.view_projection(WIDTH as f32 / HEIGHT as f32)
}
fn traversal(sponza: bool, t: f32) -> PerspectiveCamera {
    if sponza {
        PerspectiveCamera::new(62., 0.1, 100.)
            .at(-9. + 17. * t, 1.65, -0.8 + 1.6 * t)
            .looking_at(12., 4.4, 0.)
    } else {
        PerspectiveCamera::new(42., 0.1, 100.)
            .at(0., 0.3, 8. - 6. * t)
            .looking_at(0., 0., 0.)
    }
}

fn main() -> Result<()> {
    let sponza = match std::env::args().nth(1).as_deref() {
        Some("--sponza") => true,
        None | Some("--reef") => false,
        _ => return Err("choose --reef or --sponza".into()),
    };
    let mut cameras = vec![];
    let (scene, model) = if sponza {
        let meta: Value = serde_json::from_slice(
            &fs::read("target/architecture/scene.json")
                .map_err(|e| format!("{e}. First run python3 tools/architecture.py"))?,
        )?;
        for c in meta["cameras"].as_array().ok_or("expected camera list")? {
            let eye = Vec3::from_array(serde_json::from_value(c["translation"].clone())?);
            let rotation =
                Quat::from_array(serde_json::from_value(c["rotation"].clone())?).normalize();
            cameras.push(PerspectiveCamera {
                eye,
                target: eye - rotation * Vec3::Z,
                fov_y: serde_json::from_value(c["yfov"].clone())?,
                near: serde_json::from_value(c["znear"].clone())?,
                far: serde_json::from_value(c["zfar"].clone())?,
            });
        }
        assert_eq!(cameras.len(), 6);
        (
            "Intel Sponza 003",
            Model::from_glb(&fs::read("target/architecture/scene.glb")?)?,
        )
    } else {
        (
            "Reef initial pose",
            Model::from_glb(include_bytes!("data/reef.glb"))?,
        )
    };
    cameras.extend([0., 0.5, 1.].map(|t| traversal(sponza, t)));
    let start = Instant::now();
    let source = Meshlets::build(model.meshes())?;
    let build_ms = start.elapsed().as_secs_f64() * 1000.;
    let mut original = Vec::with_capacity(source.indices().len());
    let mut base = 0u32;
    for mesh in model.meshes() {
        original.extend(mesh.indices.iter().map(|&i| i + base));
        base += mesh.vertices.len() as u32;
    }
    assert_eq!(original.len(), source.indices().len());
    drop(model);
    let adapter =
        pollster::block_on(gpu::Instance::default().request_adapter(&Default::default()))?;
    let info = adapter.get_info();
    let (device, queue) = pollster::block_on(adapter.request_device(&Default::default()))?;
    let bench = Bench::new(device, queue, &source, &original)?;
    let mut views = Vec::new();
    for camera in cameras {
        views.push(bench.verify(&source, matrix(camera), false)?);
    }
    // A view pointing away from the entire scene checks zero-count reuse.
    let empty = bench.verify(
        &source,
        matrix(
            PerspectiveCamera::new(60., 0.1, 100.)
                .at(0., 0., 1000.)
                .looking_at(0., 0., 1001.),
        ),
        true,
    )?;
    let times = bench.measure(sponza)?;
    println!(
        "{}",
        serde_json::to_string_pretty(&json!({
            "scene":scene,"adapter":info.name,"backend":format!("{:?}",info.backend),"resolution":[WIDTH,HEIGHT],
            "pipeline":"depth32float 1x","primitives":source.primitive_ranges().len(),"meshlets":source.clusters().len(),
            "vertices":source.positions().len(),"indices":source.indices().len(),"triangles":source.indices().len()/3,
            "build_ms":build_ms,"position_bytes":size_of_val(source.positions()),
            "baseline_index_bytes":bench.baseline.size(),"meshlet_buffer_bytes":bench.selected.buffer_bytes(),
            "extra_bytes":bench.selected.buffer_bytes()-bench.baseline.size(),
            "views":views,"empty_view":empty,"serialized_frame_ms":times,
        }))?
    );
    Ok(())
}
