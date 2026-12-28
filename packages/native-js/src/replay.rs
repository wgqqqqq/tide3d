//! Fixed-step replay for the desktop runner and the native mobile apps.
use crate::NativeScene;
use serde_json::json;
use std::{fs, path::Path, time::Instant};
use tide3d::{Frame, wgpu as gpu};

pub const WIDTH: u32 = 640;
pub const HEIGHT: u32 = 400;
const FRAMES: usize = 36;
const WARMUP: usize = 6;
const FORMAT: gpu::TextureFormat = gpu::TextureFormat::Rgba8Unorm;
const SIZE: gpu::Extent3d = gpu::Extent3d {
    width: WIDTH,
    height: HEIGHT,
    depth_or_array_layers: 1,
};
const STRIDE: u32 = WIDTH * 4;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

/// Replay a trusted local bundle. `stage` is a no-op except on Android GFXStream.
/// The last file published is the JSON report, after both RGBA8 captures.
pub fn run(
    device: &gpu::Device,
    queue: &gpu::Queue,
    source: &str,
    out: &Path,
    name: &str,
    stage: impl Fn(),
) -> Result<()> {
    if name.is_empty()
        || !name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    {
        return Err("Invalid JS replay name".into());
    }
    fs::create_dir_all(out)?;
    let target = device.create_texture(&gpu::TextureDescriptor {
        label: Some("JS replay"),
        size: SIZE,
        mip_level_count: 1,
        sample_count: 1,
        dimension: gpu::TextureDimension::D2,
        format: FORMAT,
        usage: gpu::TextureUsages::RENDER_ATTACHMENT | gpu::TextureUsages::COPY_SRC,
        view_formats: &[],
    });
    let view = target.create_view(&Default::default());
    let setup = Instant::now();
    let mut scene = NativeScene::new(device, queue, source, WIDTH, HEIGHT)?;
    let setup_ms = setup.elapsed().as_secs_f64() * 1000.;
    let mut cpu = Vec::with_capacity(FRAMES - WARMUP);
    let mut completion = Vec::with_capacity(FRAMES - WARMUP);
    let mut last = None;
    for tick in 0..FRAMES {
        let start = Instant::now();
        let mut encoder = device.create_command_encoder(&Default::default());
        last = Some(scene.draw(
            Frame {
                device,
                queue,
                encoder: &mut encoder,
                target: &view,
                format: FORMAT,
                size: (WIDTH, HEIGHT),
            },
            tick as f64 * 1000. / 30.,
        )?);
        stage();
        queue.submit([encoder.finish()]);
        let elapsed = start.elapsed().as_secs_f64() * 1000.;
        if tick >= WARMUP {
            cpu.push(elapsed);
        }
        // Drain work outside the CPU measurement. Keep readback out of
        // timed command buffers even on the two capture frames.
        device.poll(gpu::PollType::wait_indefinitely())?;
        if tick >= WARMUP {
            // Serialized frame latency, not a GPU timestamp or a presentation interval.
            completion.push(start.elapsed().as_secs_f64() * 1000.);
        }
        if tick == WARMUP - 1 || tick == FRAMES - 1 {
            let suffix = if tick == WARMUP - 1 { "-5" } else { "" };
            fs::write(
                out.join(format!("{name}{suffix}.rgba")),
                readback(device, queue, &target, &stage)?,
            )?;
        }
    }
    let stats = last.unwrap();
    let info = device.adapter_info();
    let (median, p95) = percentiles(cpu.clone());
    let report = json!({
        "name":name,"width":WIDTH,"height":HEIGHT,"frames":FRAMES,"warmup":WARMUP,
        "backend":format!("{:?}",info.backend),"adapter":info.name,
        "setupMs":setup_ms,"cpu":cpu,"median":median,"p95":p95,
        "draws":stats.draws,"instances":stats.instances,"path":stats.path,
        "dispatches":stats.dispatches,"instanceBytes":stats.instance_bytes,"uploads":stats.uploads,
        "debug":cfg!(debug_assertions),"completion":completion,
    });
    let tmp = out.join(format!("{name}.tmp"));
    fs::write(&tmp, serde_json::to_vec(&report)?)?;
    fs::rename(tmp, out.join(format!("{name}.json")))?;
    Ok(())
}

fn percentiles(mut samples: Vec<f64>) -> (f64, f64) {
    samples.sort_unstable_by(f64::total_cmp);
    let n = samples.len();
    (
        (samples[(n - 1) / 2] + samples[n / 2]) * 0.5,
        samples[(95 * n).div_ceil(100) - 1],
    )
}

fn readback(
    device: &gpu::Device,
    queue: &gpu::Queue,
    target: &gpu::Texture,
    stage: &impl Fn(),
) -> Result<Vec<u8>> {
    const { assert!(STRIDE.is_multiple_of(gpu::COPY_BYTES_PER_ROW_ALIGNMENT)) };
    let buffer = device.create_buffer(&gpu::BufferDescriptor {
        label: Some("JS RGBA"),
        size: u64::from(STRIDE * HEIGHT),
        usage: gpu::BufferUsages::MAP_READ | gpu::BufferUsages::COPY_DST,
        mapped_at_creation: false,
    });
    let mut encoder = device.create_command_encoder(&Default::default());
    encoder.copy_texture_to_buffer(
        target.as_image_copy(),
        gpu::TexelCopyBufferInfo {
            buffer: &buffer,
            layout: gpu::TexelCopyBufferLayout {
                bytes_per_row: Some(STRIDE),
                ..Default::default()
            },
        },
        SIZE,
    );
    stage();
    queue.submit([encoder.finish()]);
    let slice = buffer.slice(..);
    let (tx, rx) = std::sync::mpsc::channel();
    slice.map_async(gpu::MapMode::Read, move |r| {
        let _ = tx.send(r);
    });
    device.poll(gpu::PollType::wait_indefinitely())?;
    rx.recv()??;
    let data = slice.get_mapped_range()?.to_vec();
    buffer.unmap();
    Ok(data)
}

#[test]
fn thirty_samples() {
    assert_eq!(
        percentiles((1..=30).rev().map(f64::from).collect()),
        (15.5, 29.)
    );
}
