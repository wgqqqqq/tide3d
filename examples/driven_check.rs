//! cargo run --release --locked --example driven_check
//! Native readback of two independent indexed detail streams plus frame timing.
use serde_json::{Value, json};
use std::{sync::mpsc, time::Instant};
use tide3d::{
    Frame, Geometry, Instance, Mat4, Vec3, driven::DrivenRenderer, mesh::PerspectiveCamera,
    wgpu as gpu,
};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const SIZE: gpu::Extent3d = gpu::Extent3d {
    width: 512,
    height: 320,
    depth_or_array_layers: 1,
};
const FORMAT: gpu::TextureFormat = gpu::TextureFormat::Rgba8Unorm;
const WARMUP: usize = 3;
const SAMPLES: usize = 16;

struct Host {
    device: gpu::Device,
    queue: gpu::Queue,
    texture: gpu::Texture,
    target: gpu::TextureView,
}
struct Snapshot {
    counts: Vec<[u32; 2]>,
    pixels: Vec<u8>,
}
impl Snapshot {
    fn different(&self, other: &Self) -> usize {
        self.pixels
            .as_chunks::<4>()
            .0
            .iter()
            .zip(other.pixels.as_chunks::<4>().0.iter())
            .filter(|(a, b)| a != b)
            .count()
    }
}

impl Host {
    fn draw(&self, r: &mut DrivenRenderer, camera: &PerspectiveCamera) -> gpu::CommandEncoder {
        let mut encoder = self.device.create_command_encoder(&Default::default());
        r.draw(
            Frame {
                device: &self.device,
                queue: &self.queue,
                encoder: &mut encoder,
                target: &self.target,
                size: (SIZE.width, SIZE.height),
                format: FORMAT,
            },
            camera,
        );
        encoder
    }
    fn capture(&self, r: &mut DrivenRenderer, camera: &PerspectiveCamera) -> Result<Snapshot> {
        let mut encoder = self.draw(r, camera);
        let offset = 8 * r.stats().batches as u64;
        let staging = self.device.create_buffer(&gpu::BufferDescriptor {
            label: Some("LOD diagnostics"),
            size: offset + u64::from(SIZE.width * SIZE.height * 4),
            usage: gpu::BufferUsages::MAP_READ | gpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        let has_counts = r.copy_draw_counts(&mut encoder, &staging);
        assert_eq!(has_counts, r.gpu_driven());
        encoder.copy_texture_to_buffer(
            self.texture.as_image_copy(),
            gpu::TexelCopyBufferInfo {
                buffer: &staging,
                layout: gpu::TexelCopyBufferLayout {
                    offset,
                    bytes_per_row: Some(SIZE.width * 4),
                    rows_per_image: None,
                },
            },
            SIZE,
        );
        self.queue.submit([encoder.finish()]);
        let (tx, rx) = mpsc::channel();
        let slice = staging.slice(..);
        slice.map_async(gpu::MapMode::Read, move |t| tx.send(t).unwrap());
        self.device.poll(gpu::PollType::wait_indefinitely())?;
        rx.recv()??;
        let bytes = slice.get_mapped_range()?;
        let (counts, pixels) = bytes.split_at(offset as usize);
        let counts = if has_counts {
            counts
                .as_chunks::<8>()
                .0
                .iter()
                .map(|b| {
                    [
                        u32::from_le_bytes(b[..4].try_into().unwrap()),
                        u32::from_le_bytes(b[4..].try_into().unwrap()),
                    ]
                })
                .collect()
        } else {
            Vec::new()
        };
        Ok(Snapshot {
            counts,
            pixels: pixels.to_vec(),
        })
    }

    fn measure(&self, r: &mut DrivenRenderer, camera: &PerspectiveCamera) -> Result<[Value; 3]> {
        let mut samples: [Vec<f64>; 3] = Default::default();
        for frame in 0..WARMUP + SAMPLES {
            for n in 0..3 {
                let path = (frame + n) % 3;
                r.set_gpu_driven(path != 0);
                r.set_lod_pixels(if path == 2 { 28. } else { 0. });
                let t = Instant::now();
                let encoder = self.draw(r, camera);
                self.queue.submit([encoder.finish()]);
                self.device.poll(gpu::PollType::wait_indefinitely())?;
                if frame >= WARMUP {
                    samples[path].push(t.elapsed().as_secs_f64() * 1000.);
                }
            }
        }
        Ok(samples.map(|mut values| {
            values.sort_unstable_by(f64::total_cmp);
            let percentile = |p: usize| values[(SAMPLES * p).div_ceil(100) - 1];
            json!({"p50":percentile(50),"p95":percentile(95)})
        }))
    }
}

fn object(x: f32, y: f32, z: f32, color: [u8; 4]) -> Instance {
    Instance {
        matrix: Mat4::from_translation(Vec3::new(x, y, z)).to_cols_array(),
        color,
    }
}
fn camera(x: f32) -> PerspectiveCamera {
    PerspectiveCamera {
        eye: Vec3::X * x,
        target: Vec3::X * x - Vec3::Z,
        near: 0.1,
        far: 128.,
        fov_y: std::f32::consts::FRAC_PI_2,
    }
}

fn main() -> Result<()> {
    let adapter =
        pollster::block_on(gpu::Instance::default().request_adapter(&Default::default()))?;
    let info = adapter.get_info();
    // Exercise initialization without compute/storage support even on a
    // modern adapter, and allow genuine downlevel hardware to open a device.
    let direct_only = std::env::args().any(|arg| arg == "--direct-only");
    let available = adapter.limits();
    let required_limits = if direct_only || !gpu::Limits::default().check_limits(&available) {
        gpu::Limits::downlevel_webgl2_defaults()
            .using_resolution(available.clone())
            .using_alignment(available)
    } else {
        gpu::Limits::default()
    };
    let (device, queue) = pollster::block_on(adapter.request_device(&gpu::DeviceDescriptor {
        required_limits,
        ..Default::default()
    }))?;
    let texture = device.create_texture(&gpu::TextureDescriptor {
        label: Some("LOD check"),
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
    let mut r = DrivenRenderer::new(&host.device);
    if direct_only {
        assert!(!r.gpu_driven());
    }
    let sync = |r: &mut DrivenRenderer, shape, data: &[Instance]| {
        r.sync(&host.device, &host.queue, shape, data)
    };
    let red = [255, 0, 0, 255];
    let cyan = [0, 255, 255, 255];
    let sphere = Geometry::Sphere;
    let cube = Geometry::Box;
    let cylinder = Geometry::Cylinder;
    for shape in [sphere, cube, cylinder] {
        r.upload(
            &host.device,
            &host.queue,
            shape,
            &shape.mesh(),
            &shape.lod(),
        )?;
    }
    let center = camera(0.);
    r.set_background(0x112233);
    let empty = host.capture(&mut r, &center)?;
    assert!(
        empty
            .pixels
            .as_chunks::<4>()
            .0
            .iter()
            .all(|p| *p == [17, 34, 51, 255])
    );
    let mut spheres = [
        object(-1., 0., -3., red),
        object(3., 0., -15., cyan),
        object(0., 0., 2., red),
        object(0., 0., -160., cyan),
        object(50., 0., -3., red),
    ];
    sync(&mut r, sphere, &spheres)?;
    sync(&mut r, cube, &[object(4.8, 0., -3., red)])?;
    let both = host.capture(&mut r, &center)?;
    let rendered = both.different(&empty);
    assert!(rendered > 100);
    if !r.gpu_driven() {
        assert!(both.counts.is_empty());
        assert_eq!(r.stats().draw_calls, 2);
        println!(
            "{}",
            json!({
                "adapter":info.name,"backend":format!("{:?}",info.backend),
                "supported":false,"forced_direct":direct_only,"gpu_driven":false,"direct_pixels":rendered
            })
        );
        return Ok(());
    }
    assert_eq!(both.counts, [[1, 1], [1, 0]]);
    assert_eq!(r.frame_graph().instance_dispatches, 2);
    assert_eq!(r.stats().draw_calls, 3);
    r.set_lod_pixels(0.);
    assert_eq!(host.capture(&mut r, &center)?.counts, [[2, 0], [1, 0]]);
    r.set_lod_pixels(28.);
    spheres[0] = object(0., 0., -20., red);
    assert_eq!(sync(&mut r, sphere, &spheres)?, size_of::<Instance>());
    assert_eq!(host.capture(&mut r, &center)?.counts, [[0, 2], [1, 0]]);
    // A rotated, nonuniform affine instance exercises the per-vertex
    // normal transform with an arbitrary sRGB material in both pathways.
    spheres[0] = Instance {
        matrix: Mat4::from_scale_rotation_translation(
            Vec3::new(1.5, 0.8, 1.1),
            tide3d::Quat::from_rotation_y(0.42),
            Vec3::new(-1., 0., -3.),
        )
        .to_cols_array(),
        color: [207, 99, 28, 255],
    };
    sync(&mut r, sphere, &spheres)?;
    r.set_lod_pixels(0.);
    let rotated = host.capture(&mut r, &center)?;
    assert!(!r.set_gpu_driven(false));
    assert_eq!(host.capture(&mut r, &center)?.different(&rotated), 0);
    assert!(r.set_gpu_driven(true));
    r.set_lod_pixels(28.);
    sync(&mut r, sphere, &[])?;
    assert_eq!(host.capture(&mut r, &center)?.counts, [[1, 0]]);
    sync(&mut r, cube, &[])?;

    // Cross both a lane boundary and the fused/parallel kernel boundary.
    // Repeated positions with different colors make source order observable.
    let short: Vec<_> = (0..513)
        .map(|i| {
            let color = [i as u8, (i >> 8) as u8 * 127, 200, 255];
            match i % 3 {
                0 => object(-1., 0., -3., color),
                1 => object(3., 0., -15., color),
                _ => object(0., 0., 2., color),
            }
        })
        .collect();
    r.set_visibility_cache(true);
    for n in [64u32, 65, 277, 512, 513, 511] {
        sync(&mut r, cylinder, &short[..n as usize])?;
        r.set_lod_pixels(28.);
        let mixed = host.capture(&mut r, &center)?;
        assert_eq!(mixed.counts, [[n.div_ceil(3), (n + 1) / 3]]);
        assert_eq!(
            r.frame_graph().instance_dispatches,
            if n <= 512 { 1 } else { 3 }
        );
        assert_eq!(host.capture(&mut r, &center)?.different(&mixed), 0);
        assert_eq!(r.frame_graph().instance_dispatches, 0);
        let hidden = host.capture(&mut r, &camera(300.))?;
        assert_eq!(hidden.counts, [[0, 0]]);
        assert_eq!(hidden.different(&empty), 0);
        r.set_lod_pixels(0.);
        let full = host.capture(&mut r, &center)?;
        assert_eq!(full.counts, [[n - n / 3, 0]]);
        r.set_gpu_driven(false);
        assert_eq!(host.capture(&mut r, &center)?.different(&full), 0);
        assert_eq!(r.frame_graph().instance_dispatches, 0);
        assert!(r.set_gpu_driven(true));
    }
    r.set_visibility_cache(false);
    r.set_lod_pixels(28.);

    // Permute a 256x256 grid, then repeat its first item with a different
    // color at equal depth to expose unstable output ordering across blocks.
    let mut grid: Vec<_> = (0..65536)
        .map(|i| {
            let j = (i * 40503u32 + 32896) & 65535;
            object(
                (j % 256) as f32 - 128.,
                (j / 256) as f32 - 128.,
                -12.37,
                if i % 2 == 0 {
                    [221, 71, 37, 255]
                } else {
                    [54, 190, 239, 255]
                },
            )
        })
        .collect();
    grid.push(Instance {
        color: cyan,
        ..grid[0]
    });
    sync(&mut r, cylinder, &grid[..63])?;
    let bytes = sync(&mut r, cylinder, &grid)?;
    assert_eq!(bytes, size_of_val(grid.as_slice()));
    assert_eq!(sync(&mut r, cylinder, &grid)?, 0);
    assert!(r.gpu_driven());
    let mixed = host.capture(&mut r, &center)?;
    assert_eq!(mixed.counts, [[432, 730]]);
    // Only the first and last instances change. Both were visible at x=0.
    grid[0].matrix[12] = 300.;
    grid[65536].matrix[12] = 300.;
    let sparse = sync(&mut r, cylinder, &grid)?;
    assert_eq!(sparse, 2 * size_of::<Instance>());
    let edited = host.capture(&mut r, &center)?;
    assert_eq!(edited.counts[0].iter().sum::<u32>(), 1160);
    assert!(edited.different(&mixed) > 0);
    grid[0].matrix[12] = 0.;
    grid[65536].matrix[12] = 0.;
    assert_eq!(sync(&mut r, cylinder, &grid)?, sparse);
    assert_eq!(host.capture(&mut r, &center)?.different(&mixed), 0);
    let shifted = host.capture(&mut r, &camera(130.))?;
    assert_eq!(shifted.counts[0].iter().sum::<u32>(), 513);
    let hidden = host.capture(&mut r, &camera(300.))?;
    assert_eq!(hidden.counts, [[0, 0]]);
    assert_eq!(hidden.different(&empty), 0);
    r.set_lod_pixels(0.);
    let full = host.capture(&mut r, &center)?;
    assert_eq!(full.counts, [[1162, 0]]);
    assert!(!r.set_gpu_driven(false));
    let direct = host.capture(&mut r, &center)?;
    let changed = full.different(&direct);
    assert_eq!(changed, 0, "full-detail indirect image must match direct");
    assert!(
        mixed.different(&direct) > 0,
        "LOD must actually change geometry"
    );
    assert!(r.set_gpu_driven(true));
    r.set_lod_pixels(28.);
    assert_eq!(host.capture(&mut r, &center)?.different(&mixed), 0);
    let [direct_ms, full_ms, lod_ms] = host.measure(&mut r, &center)?;
    println!(
        "{}",
        json!({
            "adapter":info.name,"backend":format!("{:?}",info.backend),"supported":true,
            "size":[SIZE.width,SIZE.height],"instances":grid.len(),"instance_bytes":bytes,
            "sparse_edit_bytes":sparse,"camera_only_instance_bytes":0,"changed_pixels_full_detail":changed,"lod_pixel_changes":mixed.different(&direct),
            "high":mixed.counts[0][0],"low":mixed.counts[0][1],"shifted":shifted.counts[0],
            "full_detail_triangles":cylinder.mesh().indices.len()/3,"low_detail_triangles":cylinder.lod().indices.len()/3,
            "warmup":WARMUP,"samples":SAMPLES,"serialized_frame_ms":{"direct":direct_ms,"gpu_full":full_ms,"gpu_lod":lod_ms}
        })
    );
    Ok(())
}
