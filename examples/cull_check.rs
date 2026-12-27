//! cargo run --release --locked --example cull_check
//! Offscreen pixel and count checks, followed by serialized frame latency.
use serde_json::{Value, json};
use std::{sync::mpsc, time::Instant};
use tide3d::{Camera, Frame, Instance, Mat4, Quat, Renderer, Vec3, wgpu as gpu};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const SIZE: gpu::Extent3d = gpu::Extent3d {
    width: 512,
    height: 320,
    depth_or_array_layers: 1,
};
const FORMAT: gpu::TextureFormat = gpu::TextureFormat::Rgba8Unorm;
const WARMUP: usize = 6;
const SAMPLES: usize = 40;

struct Host {
    device: gpu::Device,
    queue: gpu::Queue,
    texture: gpu::Texture,
    target: gpu::TextureView,
}

impl Host {
    fn draw(&self, renderer: &mut Renderer, camera: &Camera) -> gpu::CommandEncoder {
        let mut encoder = self.device.create_command_encoder(&Default::default());
        renderer.draw(
            Frame {
                encoder: &mut encoder,
                device: &self.device,
                queue: &self.queue,
                target: &self.target,
                size: (SIZE.width, SIZE.height),
                format: FORMAT,
            },
            camera,
        );
        encoder
    }

    fn capture(
        &self,
        renderer: &mut Renderer,
        camera: &Camera,
    ) -> Result<(Option<[u32; 2]>, Vec<u8>)> {
        // Reserve the first 8 bytes for the optional camera and light counts.
        let row = SIZE.width * 4;
        let staging = self.device.create_buffer(&gpu::BufferDescriptor {
            label: Some("count and pixels"),
            size: u64::from(row * SIZE.height + 8),
            usage: gpu::BufferUsages::COPY_DST | gpu::BufferUsages::MAP_READ,
            mapped_at_creation: false,
        });
        let mut encoder = self.draw(renderer, camera);
        let has_count = renderer.copy_draw_counts(&mut encoder, &staging);
        encoder.copy_texture_to_buffer(
            self.texture.as_image_copy(),
            gpu::TexelCopyBufferInfo {
                buffer: &staging,
                layout: gpu::TexelCopyBufferLayout {
                    offset: 8,
                    bytes_per_row: Some(row),
                    rows_per_image: None,
                },
            },
            SIZE,
        );
        self.queue.submit([encoder.finish()]);
        let (tx, rx) = mpsc::channel();
        let slice = staging.slice(..);
        slice.map_async(gpu::MapMode::Read, move |status| tx.send(status).unwrap());
        self.device.poll(gpu::PollType::wait_indefinitely())?;
        rx.recv()??;
        let bytes = slice.get_mapped_range()?;
        let count = has_count.then(|| {
            [
                u32::from_le_bytes(bytes[..4].try_into().unwrap()),
                u32::from_le_bytes(bytes[4..8].try_into().unwrap()),
            ]
        });
        Ok((count, bytes[8..].to_vec()))
    }

    fn latency(&self, renderers: &mut [Renderer; 2], camera: &Camera) -> Result<[Value; 2]> {
        let mut samples = [Vec::new(), Vec::new()];
        for frame in 0..WARMUP + SAMPLES {
            // Alternate the order to reduce systematic bias towards either path.
            for i in [frame % 2, 1 - frame % 2] {
                let start = Instant::now();
                let encoder = self.draw(&mut renderers[i], camera);
                self.queue.submit([encoder.finish()]);
                self.device.poll(gpu::PollType::wait_indefinitely())?;
                if frame >= WARMUP {
                    samples[i].push(start.elapsed().as_secs_f64() * 1000.);
                }
            }
        }
        Ok(samples.map(|mut ms| {
            ms.sort_unstable_by(f64::total_cmp);
            let p = |pct: usize| ms[(SAMPLES * pct).div_ceil(100) - 1];
            json!({"p50": p(50), "p95": p(95)})
        }))
    }
}

fn cube(x: f32, y: f32, z: f32) -> Instance {
    Instance {
        matrix: Mat4::from_scale_rotation_translation(
            Vec3::splat(0.65),
            Quat::from_rotation_z(0.2),
            Vec3::new(x, y, z),
        )
        .to_cols_array(),
        color: [191, 128, 240, 255],
    }
}

fn main() -> Result<()> {
    let (width, height) = match std::env::args().nth(1).as_deref() {
        None => (128, 64),
        Some("--large") => (256, 256),
        _ => return Err("Expected no arguments or --large".into()),
    };
    let instance = gpu::Instance::default();
    let adapter = pollster::block_on(instance.request_adapter(&Default::default()))?;
    let info = adapter.get_info();
    let (device, queue) = pollster::block_on(adapter.request_device(&Default::default()))?;
    let mut indirect = Renderer::new(&device);
    if !indirect.set_gpu_culling(&device, true) {
        println!("{}", json!({"supported":false, "adapter": info.name}));
        return Ok(());
    }
    let texture = device.create_texture(&gpu::TextureDescriptor {
        label: Some("culling check"),
        size: SIZE,
        mip_level_count: 1,
        sample_count: 1,
        dimension: gpu::TextureDimension::D2,
        format: FORMAT,
        usage: gpu::TextureUsages::RENDER_ATTACHMENT | gpu::TextureUsages::COPY_SRC,
        view_formats: &[],
    });
    let target = texture.create_view(&Default::default());
    let host = Host {
        device,
        queue,
        texture,
        target,
    };
    let mut direct = Renderer::new(&host.device);
    let camera = Camera {
        eye: Vec3::new(0., 0., 12.),
        target: Vec3::ZERO,
        half_width: 8.,
        half_height: 5.,
        near: 0.1,
        far: 32.,
    };
    let sync = |renderer: &mut Renderer, batch: &[Instance]| {
        renderer.sync(&host.device, &host.queue, batch)
    };

    // An off-camera caster must still darken the visible receiver.
    let shadows = [cube(-7.25, 0.25, 0.), cube(-9., 3., 1.)];
    sync(&mut direct, &shadows[..1]);
    let (_, unshadowed) = host.capture(&mut direct, &camera)?;
    sync(&mut direct, &shadows);
    sync(&mut indirect, &shadows);
    let (_, shadowed) = host.capture(&mut direct, &camera)?;
    assert!(
        unshadowed != shadowed,
        "caster should cast a visible shadow"
    );
    let (count, result) = host.capture(&mut indirect, &camera)?;
    assert_eq!(count, Some([1, 2]));
    assert!(shadowed == result, "offscreen caster changed");

    let mut batch: Vec<_> = (-height..height)
        .flat_map(|y| (-width..width).map(move |x| cube(x as f32, y as f32, 0.)))
        .collect();
    // Duplicate at equal depth, different color. A changed order can change pixels.
    batch.push(Instance {
        color: [255, 0, 0, 255],
        ..cube(0., 0., 0.)
    });
    let bytes = size_of_val(batch.as_slice());
    for r in [&mut direct, &mut indirect] {
        assert_eq!(sync(r, &batch), bytes);
        assert_eq!(sync(r, &batch), 0);
    }
    if !indirect.gpu_culling() {
        println!(
            "{}",
            json!({"supported":false, "adapter":info.name, "instances":batch.len()})
        );
        return Ok(());
    }
    let (no_count, reference) = host.capture(&mut direct, &camera)?;
    assert_eq!(no_count, None);
    let (count, result) = host.capture(&mut indirect, &camera)?;
    let [visible, casters] = count.unwrap();
    assert!((1..batch.len() as u32).contains(&casters));
    assert_eq!(visible, 17 * 11 + 1); // includes partially visible edges
    let changed = reference
        .as_chunks::<4>()
        .0
        .iter()
        .zip(result.as_chunks::<4>().0)
        .filter(|(a, b)| a != b)
        .count();
    assert_eq!(changed, 0, "direct and indirect pixels differ");

    let shifted = Camera {
        eye: camera.eye + Vec3::X * 1024.,
        target: camera.target + Vec3::X * 1024.,
        ..camera
    };
    assert_eq!(host.capture(&mut indirect, &shifted)?.0, Some([0, casters]));
    let mut renderers = [direct, indirect];
    let [direct_ms, indirect_ms] = host.latency(&mut renderers, &camera)?;
    let renderer = &mut renderers[1];
    assert_eq!(host.capture(renderer, &camera)?.0, Some([visible, casters]));
    assert_eq!(sync(renderer, &[]), 0);
    assert_eq!(host.capture(renderer, &camera)?.0, Some([0, 0]));
    assert!(!renderer.set_gpu_culling(&host.device, false));
    assert_eq!(sync(renderer, &batch), bytes);
    assert!(renderer.set_gpu_culling(&host.device, true));
    assert_eq!(sync(renderer, &batch), 0);
    assert_eq!(host.capture(renderer, &camera)?.0, Some([visible, casters]));

    println!(
        "{}",
        json!({
            "supported": true, "adapter": info.name, "backend": format!("{:?}", info.backend),
            "size": [SIZE.width, SIZE.height], "instances": batch.len(), "visible": visible,"casters": casters,
            "changed_pixels": changed, "offscreen_shadow_matches": true,
            "warmup_per_path": WARMUP, "samples_per_path": SAMPLES,
            "serialized_frame_ms": {"direct": direct_ms, "indirect": indirect_ms},
        })
    );
    Ok(())
}
