//! Native offscreen stress test. Run with cargo run --release --locked --example million
use serde_json::{Value, json};
use std::{sync::mpsc, time::Instant};
use tide3d::{
    Frame, Geometry, Instance, Mat4, Vec3, driven::DrivenRenderer, mesh::PerspectiveCamera,
    wgpu as gpu,
};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const COUNT: usize = 1_000_000;
const SIDE: u32 = 1024;
const FORMAT: gpu::TextureFormat = gpu::TextureFormat::Rgba8Unorm;
const THRESHOLD: f32 = 0.75;
const WARMUP: usize = 4;
const SAMPLES: usize = 24;

// The stride is coprime to one million. Scatter consecutive grid cells over
// many workgroups, and put the upper-right corner at the very last source ID.
fn instance(i: usize) -> Instance {
    let cell = ((i as u64 + 1) * 104_729 - 1) % COUNT as u64;
    let (x, y) = (cell % 1000, cell / 1000);
    let size = if x % 8 == y % 8 { 0.875 } else { 0.625 };
    let center = Vec3::new(x as f32 - 499.5, y as f32 - 499.5, 0.);
    Instance {
        matrix: (Mat4::from_translation(center) * Mat4::from_scale(Vec3::splat(size)))
            .to_cols_array(),
        color: [
            32 + (x % 192) as u8,
            64 + (y % 160) as u8,
            128 + ((13 * x + 37 * y) % 127) as u8,
            255,
        ],
    }
}

fn camera(x: f32, y: f32) -> PerspectiveCamera {
    PerspectiveCamera {
        eye: Vec3::new(x, y, 500.),
        target: Vec3::new(x, y, 0.),
        fov_y: std::f32::consts::FRAC_PI_2,
        near: 1.,
        far: 1000.,
    }
}

// Independent world-space oracle. At 90 degrees on a square target, the
// frustum half-width equals depth. The grid never grazes a frustum plane.
fn reference(data: &[Instance], camera: &PerspectiveCamera) -> [u32; 2] {
    let mut counts = [0; 2];
    for item in data {
        let m = &item.matrix;
        let depth = camera.eye.z - m[14];
        let radius = m[0] * 0.5;
        if (m[12] - camera.eye.x).abs() <= depth + radius
            && (m[13] - camera.eye.y).abs() <= depth + radius
        {
            let diameter = SIDE as f32 * radius / depth;
            counts[usize::from(diameter < THRESHOLD)] += 1;
        }
    }
    counts
}

struct Bench {
    device: gpu::Device,
    queue: gpu::Queue,
    texture: gpu::Texture,
    target: gpu::TextureView,
    renderer: DrivenRenderer,
}

impl Bench {
    fn encode(&mut self, camera: &PerspectiveCamera) -> gpu::CommandEncoder {
        let mut encoder = self.device.create_command_encoder(&Default::default());
        self.renderer.draw(
            Frame {
                device: &self.device,
                queue: &self.queue,
                encoder: &mut encoder,
                target: &self.target,
                size: (SIDE, SIDE),
                format: FORMAT,
            },
            camera,
        );
        encoder
    }

    fn readback(
        &mut self,
        camera: &PerspectiveCamera,
        hierarchical: bool,
    ) -> Result<([u32; 2], Vec<u8>)> {
        self.renderer.set_hierarchical_scan(hierarchical);
        let mut encoder = self.encode(camera);
        let staging = self.device.create_buffer(&gpu::BufferDescriptor {
            label: Some("million counters and color"),
            size: 8 + u64::from(SIDE * SIDE * 4),
            usage: gpu::BufferUsages::COPY_DST | gpu::BufferUsages::MAP_READ,
            mapped_at_creation: false,
        });
        assert!(self.renderer.copy_draw_counts(&mut encoder, &staging));
        encoder.copy_texture_to_buffer(
            self.texture.as_image_copy(),
            gpu::TexelCopyBufferInfo {
                buffer: &staging,
                layout: gpu::TexelCopyBufferLayout {
                    offset: 8,
                    bytes_per_row: Some(SIDE * 4),
                    rows_per_image: None,
                },
            },
            self.texture.size(),
        );
        self.queue.submit([encoder.finish()]);
        let slice = staging.slice(..);
        let (tx, rx) = mpsc::channel();
        slice.map_async(gpu::MapMode::Read, move |r| tx.send(r).unwrap());
        self.device.poll(gpu::PollType::wait_indefinitely())?;
        rx.recv()??;
        let bytes = slice.get_mapped_range()?;
        let counts =
            std::array::from_fn(|i| u32::from_le_bytes(bytes[i * 4..][..4].try_into().unwrap()));
        Ok((counts, bytes[8..].to_vec()))
    }

    fn measure(&mut self, camera: &PerspectiveCamera) -> Result<[Value; 2]> {
        let mut times: [Vec<f64>; 2] = std::array::from_fn(|_| Vec::with_capacity(SAMPLES));
        // Alternate AB and BA pairs so neither path always goes first.
        for frame in 0..WARMUP + SAMPLES {
            for offset in 0..2 {
                let mode = (frame + offset) % 2;
                self.renderer.set_hierarchical_scan(mode == 1);
                let start = Instant::now();
                let encoder = self.encode(camera);
                self.queue.submit([encoder.finish()]);
                self.device.poll(gpu::PollType::wait_indefinitely())?;
                if frame >= WARMUP {
                    times[mode].push(start.elapsed().as_secs_f64() * 1000.);
                }
            }
        }
        Ok(times.map(|mut samples| {
            samples.sort_unstable_by(f64::total_cmp);
            let percentile = |p: usize| samples[(p * samples.len()).div_ceil(100) - 1];
            json!({"p50": percentile(50), "p95": percentile(95)})
        }))
    }
}

fn main() -> Result<()> {
    let adapter =
        pollster::block_on(gpu::Instance::default().request_adapter(&Default::default()))?;
    let info = adapter.get_info();
    let (device, queue) = pollster::block_on(adapter.request_device(&Default::default()))?;
    let mut renderer = DrivenRenderer::new(&device);
    if !renderer.gpu_driven() {
        return Err("million requires GPU culling and indirect indexed draws".into());
    }
    renderer.set_background(0);
    renderer.set_lod_pixels(THRESHOLD);
    // Keep the fully visible stress case to 1.125M triangles. Both levels
    // use real indexed draws over the same screen-facing unit bounds.
    let high = Geometry::Plane.mesh();
    let mut low = high.clone();
    low.indices.truncate(3);
    renderer.upload(&device, &queue, Geometry::Plane, &high, &low)?;
    let data: Vec<_> = (0..COUNT).map(instance).collect();
    let upload = renderer.sync(&device, &queue, Geometry::Plane, &data)?;
    assert_eq!(upload, size_of_val(data.as_slice()));
    if !renderer.gpu_driven() {
        return Err("device cannot fit the million-instance batch in one storage binding".into());
    }
    assert_eq!(renderer.stats().draw_calls, 2);
    let cases = [
        ("hidden", camera(1000., 0.), 0),
        ("last_only", camera(999., 999.), 1),
        ("one_percent", camera(990., 0.), 10_000),
        ("half", camera(500., 0.), 500_000),
        ("full", camera(0., 0.), 1_000_000),
    ]
    .map(|(name, camera, total)| {
        let expected = reference(&data, &camera);
        assert_eq!(expected.iter().sum::<u32>(), total, "{name}");
        (name, camera, expected)
    });
    drop(data);
    let texture = device.create_texture(&gpu::TextureDescriptor {
        label: Some("million offscreen"),
        size: gpu::Extent3d {
            width: SIDE,
            height: SIDE,
            depth_or_array_layers: 1,
        },
        mip_level_count: 1,
        sample_count: 1,
        dimension: gpu::TextureDimension::D2,
        format: FORMAT,
        usage: gpu::TextureUsages::RENDER_ATTACHMENT | gpu::TextureUsages::COPY_SRC,
        view_formats: &[],
    });
    let target = texture.create_view(&Default::default());
    let mut bench = Bench {
        device,
        queue,
        texture,
        target,
        renderer,
    };
    let mut views = Vec::new();
    for (name, camera, expected) in cases {
        let (baseline, pixels) = bench.readback(&camera, false)?;
        let (counts, parallel) = bench.readback(&camera, true)?;
        assert_eq!(baseline, expected, "{name} single-workgroup counts");
        assert_eq!(counts, expected, "{name} hierarchical counts");
        assert!(pixels == parallel, "{name} scans produced different pixels");
        let shaded = pixels
            .as_chunks::<4>()
            .0
            .iter()
            .filter(|p| **p != [0, 0, 0, 255])
            .count();
        assert_eq!(shaded > 0, expected != [0, 0], "{name} raster coverage");
        let [single, hierarchical] = bench.measure(&camera)?;
        views.push(json!({
            "view": name, "eye": camera.eye.to_array(), "cpu": expected, "gpu": counts,
            "visible": counts[0] + counts[1], "triangles": 2 * counts[0] + counts[1],
            "shaded_pixels": shaded, "different_pixels": 0,
            "serialized_frame_ms": {"single": single, "hierarchical": hierarchical}
        }));
    }
    println!(
        "{}",
        json!({
            "adapter": info.name, "backend": format!("{:?}",info.backend),
            "instances": COUNT, "instance_upload_bytes": upload, "camera_only_instance_bytes": 0,
            "size": [SIDE, SIDE], "lod_pixels": THRESHOLD, "warmup": WARMUP, "samples": SAMPLES,
            "views": views
        })
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn grid_has_unique_cells_and_a_final_lane_witness() {
        let mut seen = vec![false; COUNT];
        for i in 0..COUNT {
            let m = instance(i).matrix;
            let cell = (m[13] + 499.5) as usize * 1000 + (m[12] + 499.5) as usize;
            assert!(!seen[cell]);
            seen[cell] = true;
        }
        let last = instance(COUNT - 1);
        assert_eq!(reference(&[last], &camera(999., 999.)), [1, 0]);
        assert_eq!(reference(&[last], &camera(1000., 0.)), [0, 0]);
    }
}
