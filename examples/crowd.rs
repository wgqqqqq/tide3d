//! cargo run --release --locked --features models --example crowd [-- --figure]
//! Exercise GPU tracks, hierarchy and palettes independently of rasterization,
//! then measure the full skinning draw at the same population.
use serde_json::json;
use std::{sync::mpsc, time::Instant};
use tide3d::{
    Instance, Mat4, Vec3,
    crowd::{CrowdBatch, Playback},
    wgpu as gpu,
};
use tide3d_gltf::Model;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const SIDE: usize = 100;
const COUNT: usize = SIDE * SIDE;
const WIDTH: u32 = 1600;
const SIZE: gpu::Extent3d = gpu::Extent3d {
    width: WIDTH,
    height: WIDTH,
    depth_or_array_layers: 1,
};
const FORMAT: gpu::TextureFormat = gpu::TextureFormat::Rgba8UnormSrgb;
const SAMPLES: usize = 24;
const WARM: usize = 4;

struct Host {
    device: gpu::Device,
    queue: gpu::Queue,
    color: gpu::Texture,
    target: gpu::TextureView,
    depth: gpu::TextureView,
}
impl Host {
    fn new() -> Result<Self> {
        let adapter =
            pollster::block_on(gpu::Instance::default().request_adapter(&Default::default()))?;
        let (device, queue) = pollster::block_on(adapter.request_device(&Default::default()))?;
        let texture = |format, usage| {
            device.create_texture(&gpu::TextureDescriptor {
                label: Some("Crowd offscreen"),
                size: SIZE,
                sample_count: 1,
                mip_level_count: 1,
                dimension: gpu::TextureDimension::D2,
                format,
                usage: gpu::TextureUsages::RENDER_ATTACHMENT | usage,
                view_formats: &[],
            })
        };
        let color = texture(FORMAT, gpu::TextureUsages::COPY_SRC);
        let depth = texture(
            gpu::TextureFormat::Depth32Float,
            gpu::TextureUsages::empty(),
        )
        .create_view(&Default::default());
        let target = color.create_view(&Default::default());
        Ok(Self {
            device,
            queue,
            color,
            target,
            depth,
        })
    }

    fn read(
        &self,
        size: u64,
        copy: impl FnOnce(&mut gpu::CommandEncoder, &gpu::Buffer),
    ) -> Result<Vec<u8>> {
        let mut encoder = self.device.create_command_encoder(&Default::default());
        let dst = self.device.create_buffer(&gpu::BufferDescriptor {
            label: Some("Crowd validation"),
            size,
            mapped_at_creation: false,
            usage: gpu::BufferUsages::COPY_DST | gpu::BufferUsages::MAP_READ,
        });
        copy(&mut encoder, &dst);
        self.queue.submit([encoder.finish()]);
        let (tx, rx) = mpsc::channel();
        let slice = dst.slice(..);
        slice.map_async(gpu::MapMode::Read, move |r| tx.send(r).unwrap());
        self.device.poll(gpu::PollType::wait_indefinitely())?;
        rx.recv()??;
        let bytes = slice.get_mapped_range()?.to_vec();
        dst.unmap();
        Ok(bytes)
    }

    fn pixels(&self) -> Result<Vec<u8>> {
        self.read(u64::from(WIDTH * WIDTH * 4), |encoder, dst| {
            encoder.copy_texture_to_buffer(
                self.color.as_image_copy(),
                gpu::TexelCopyBufferInfo {
                    buffer: dst,
                    layout: gpu::TexelCopyBufferLayout {
                        bytes_per_row: Some(WIDTH * 4),
                        ..Default::default()
                    },
                },
                SIZE,
            );
        })
    }

    fn run(&self, batch: &CrowdBatch, seconds: f32, draw: bool) -> Result<f64> {
        let begin = Instant::now();
        let mut encoder = self.device.create_command_encoder(&Default::default());
        batch
            .animation()
            .sample(&self.queue, &mut encoder, seconds)?;
        if draw {
            let mut pass = encoder.begin_render_pass(&gpu::RenderPassDescriptor {
                label: Some("10,000 actors"),
                color_attachments: &[Some(gpu::RenderPassColorAttachment {
                    view: &self.target,
                    resolve_target: None,
                    depth_slice: None,
                    ops: gpu::Operations {
                        load: gpu::LoadOp::Clear(gpu::Color {
                            r: 0.003,
                            g: 0.01,
                            b: 0.024,
                            a: 1.,
                        }),
                        store: gpu::StoreOp::Store,
                    },
                })],
                depth_stencil_attachment: Some(gpu::RenderPassDepthStencilAttachment {
                    view: &self.depth,
                    stencil_ops: None,
                    depth_ops: Some(gpu::Operations {
                        load: gpu::LoadOp::Clear(1.),
                        store: gpu::StoreOp::Discard,
                    }),
                }),
                ..Default::default()
            });
            batch.draw(&mut pass);
        }
        self.queue.submit([encoder.finish()]);
        self.device.poll(gpu::PollType::wait_indefinitely())?;
        Ok(begin.elapsed().as_secs_f64() * 1000.)
    }

    fn verify(
        &self,
        batch: &CrowdBatch,
        cpu: &mut Model,
        clocks: &[Playback],
        time: f32,
    ) -> Result<f32> {
        let source = batch.animation().palettes();
        let bytes = self.read(source.size(), |encoder, dst| {
            encoder.copy_buffer_to_buffer(source, 0, dst, 0, source.size())
        })?;
        let mut values = bytes
            .as_chunks::<4>()
            .0
            .iter()
            .map(|v| f32::from_le_bytes(*v));
        let mut error = 0_f32;
        for (actor, clock) in clocks.iter().enumerate() {
            let t = (time * clock.speed + clock.offset).rem_euclid(cpu.duration());
            cpu.sample_pose(t)?;
            for matrix in cpu.palette(0).unwrap() {
                for expected in matrix.to_cols_array() {
                    let actual = values.next().unwrap();
                    assert!(
                        actual.is_finite(),
                        "non-finite joint for actor {actor} at {t}"
                    );
                    error = error.max((actual - expected).abs());
                }
            }
        }
        assert!(values.next().is_none());
        assert!(error < 1e-4, "palette error {error} at {time}");
        Ok(error)
    }
}

fn placement(model: &Model) -> Vec<Instance> {
    let mut lo = Vec3::splat(f32::INFINITY);
    let mut hi = -lo;
    for mesh in model.meshes() {
        for v in &mesh.vertices {
            let p = Vec3::from_array(v.position);
            lo = lo.min(p);
            hi = hi.max(p);
        }
    }
    let center = (lo + hi) * 0.5;
    let scale = 1.7 / (hi - lo).max_element();
    (0..COUNT)
        .map(|i| {
            let x = (i % SIDE) as f32 * 2. - SIDE as f32 + 1.;
            let y = (i / SIDE) as f32 * 2. - SIDE as f32 + 1.;
            let matrix = Mat4::from_translation(Vec3::new(x, y, 0.))
                * Mat4::from_scale(Vec3::splat(scale))
                * Mat4::from_translation(-center);
            Instance {
                matrix: matrix.to_cols_array(),
                color: [
                    [100, 211, 255, 255],
                    [255, 157, 91, 255],
                    [169, 237, 202, 255],
                    [212, 207, 255, 255],
                ][(i * 13 + i / SIDE * 3) % 4],
            }
        })
        .collect()
}

fn save(name: &str, pixels: &[u8]) -> Result<()> {
    std::fs::create_dir_all("target/crowd")?;
    let file = std::fs::File::create(format!("target/crowd/{name}.png"))?;
    let mut png = png::Encoder::new(std::io::BufWriter::new(file), WIDTH, WIDTH);
    png.set_color(png::ColorType::Rgba);
    png.set_depth(png::BitDepth::Eight);
    let mut writer = png.write_header()?;
    writer.write_image_data(pixels)?;
    writer.finish()?;
    Ok(())
}

fn metrics(mut t: Vec<f64>) -> serde_json::Value {
    t.sort_by(f64::total_cmp);
    json!({"p50":t[(SAMPLES*50).div_ceil(100)-1],"p95":t[(SAMPLES*95).div_ceil(100)-1]})
}

fn main() -> Result<()> {
    let (name, mut model) = match std::env::args().nth(1).as_deref() {
        None => ("Reef", Model::from_glb(include_bytes!("data/reef.glb"))?),
        Some("--figure") => (
            "RiggedFigure",
            Model::from_glb(
                &std::fs::read("target/khronos/RiggedFigure.glb")
                    .map_err(|e| format!("{e}. Run python3 tools/khronos.py first"))?,
            )?,
        ),
        _ => return Err("usage: crowd [--figure]".into()),
    };
    let host = Host::new()?;
    let info = host.device.adapter_info();
    let duration = model.duration();
    let mut clocks = (0..COUNT)
        .map(|i| Playback {
            offset: (i * 7919 % COUNT) as f32 * duration / (COUNT as f32),
            speed: ((i % 65) as f32 - 32.) / 16.,
        })
        .collect::<Vec<_>>();
    clocks[0] = Playback::default();
    clocks[1] = Playback {
        offset: duration,
        speed: 0.,
    };
    clocks[2] = Playback {
        offset: 0.,
        speed: -1.,
    };
    let batch = CrowdBatch::new(&host.device, &model, 0, &clocks, &placement(&model), FORMAT)?;
    let bound = SIDE as f32;
    batch.set_view_projection(
        &host.queue,
        Mat4::orthographic_rh(-bound, bound, -bound, bound, -5., 5.),
    )?;
    let stats = batch.animation().stats();
    let vertices: usize = model.meshes().iter().map(|m| m.vertices.len()).sum();
    let triangles: usize = model.meshes().iter().map(|m| m.indices.len() / 3).sum();
    for i in 0..model.meshes().len() {
        assert_eq!(model.skin_binding(i).unwrap().0, 0);
    }
    let mut error = 0_f32;
    let times = [0., duration, -0.125, 0.4375];
    let mut previous: Option<Vec<u8>> = None;
    let mut coverage = 0;
    let mut changed = 0;
    for (i, time) in times.into_iter().enumerate() {
        if i == 2 {
            clocks[3] = Playback {
                offset: -0.125,
                speed: 0.,
            };
            batch.animation().set_playback(&host.queue, 3, clocks[3])?;
            assert!(
                batch
                    .animation()
                    .set_playback(&host.queue, COUNT as u32, clocks[3])
                    .is_err()
            );
        }
        let draw = i == 0 || i == 3;
        host.run(&batch, time, draw)?;
        error = error.max(host.verify(&batch, &mut model, &clocks, time)?);
        if draw {
            let frame = host.pixels()?;
            let pixels = frame.as_chunks::<4>().0;
            let mut occupied = [false; COUNT];
            let cell = WIDTH as usize / SIDE;
            coverage = 0;
            for (pixel, color) in pixels.iter().enumerate() {
                if color != &pixels[0] {
                    coverage += 1;
                    let (x, y) = (pixel % (WIDTH as usize), pixel / (WIDTH as usize));
                    occupied[(y / cell) * SIDE + (x / cell)] = true;
                }
            }
            assert!(
                occupied.iter().all(|&hit| hit),
                "empty cell in the 100 × 100 grid"
            );
            if let Some(first) = previous {
                changed = pixels
                    .iter()
                    .zip(first.as_chunks::<4>().0)
                    .filter(|(a, b)| a != b)
                    .count();
                assert!(changed > 0);
                save(name, &frame)?;
            }
            previous = Some(frame);
        }
    }
    let mut pose = Vec::new();
    let mut full = Vec::new();
    for i in 0..(SAMPLES + WARM) {
        let time = i as f32 / 60.;
        for draw in [i % 2 == 0, i % 2 != 0] {
            let ms = host.run(&batch, time, draw)?;
            if i >= WARM {
                if draw { full.push(ms) } else { pose.push(ms) }
            }
        }
    }
    // Separate close-up for visual inspection. Excluded from the timed pass.
    batch.set_view_projection(
        &host.queue,
        Mat4::orthographic_rh(-4., 4., -4., 4., -5., 5.),
    )?;
    host.run(&batch, times[3], true)?;
    save(&format!("{name}-detail"), &host.pixels()?)?;
    let report = json!({
        "adapter":info.name,"backend":format!("{:?}",info.backend),"asset":name,
        "actors":stats.actors,"nodes_per_actor":stats.nodes,"joints_per_actor":stats.joints,
        "clip_seconds":duration,"palette_matrices":stats.joints*stats.actors,
        "storage_bytes":{"clip":stats.clip_bytes,"playback":stats.playback_bytes,"scratch":stats.scratch_bytes,"palettes":stats.palette_bytes},
        "frame_upload_bytes":16,"compute_dispatches":1,"pose_only_draws":0,"full_draws":1,
        "size":[WIDTH,WIDTH],"source_vertices_per_actor":vertices,"submitted_triangles":triangles*COUNT,
        "checks":{"times":times,"palette_matrices_checked":times.len()*COUNT*stats.joints as usize,
        "maximum_absolute_component_error":error,"occupied_grid_cells":COUNT,"covered_pixels":coverage,"changed_pixels":changed},
        "warmup_per_path":WARM,"samples_per_path":SAMPLES,
        "pose_only_ms":metrics(pose),"pose_and_draw_ms":metrics(full),
    });
    println!("{}", serde_json::to_string_pretty(&report)?);
    Ok(())
}
