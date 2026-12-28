//! Common RGBA8 readback for fixed-size replays and live desktop captures.
use tide3d::wgpu as gpu;
pub const WIDTH: u32 = 640;
pub const HEIGHT: u32 = 400;
pub const FRAMES: usize = 36;
pub const WARMUP: usize = 6;
pub const FORMAT: gpu::TextureFormat = gpu::TextureFormat::Rgba8Unorm;
pub const SIZE: gpu::Extent3d = gpu::Extent3d {
    width: WIDTH,
    height: HEIGHT,
    depth_or_array_layers: 1,
};
pub const STRIDE: u32 = WIDTH * 4;

pub fn percentiles(mut samples: Vec<f64>) -> (f64, f64) {
    samples.sort_unstable_by(f64::total_cmp);
    let n = samples.len();
    (
        (samples[(n - 1) / 2] + samples[n / 2]) * 0.5,
        samples[(95 * n).div_ceil(100) - 1],
    )
}

pub fn readback(
    device: &gpu::Device,
    queue: &gpu::Queue,
    target: &gpu::Texture,
    stage: &impl Fn(),
) -> Result<Vec<u8>, Box<dyn std::error::Error>> {
    let bgra = match target.format() {
        gpu::TextureFormat::Rgba8Unorm => false,
        gpu::TextureFormat::Bgra8Unorm => true,
        _ => return Err("Expected an 8-bit RGBA or BGRA target".into()),
    };
    let size = target.size();
    let row = size.width * 4;
    let stride = row.next_multiple_of(gpu::COPY_BYTES_PER_ROW_ALIGNMENT);
    let buffer = device.create_buffer(&gpu::BufferDescriptor {
        label: Some("RGBA readback"),
        size: u64::from(stride) * u64::from(size.height),
        usage: gpu::BufferUsages::MAP_READ | gpu::BufferUsages::COPY_DST,
        mapped_at_creation: false,
    });
    let mut encoder = device.create_command_encoder(&Default::default());
    encoder.copy_texture_to_buffer(
        target.as_image_copy(),
        gpu::TexelCopyBufferInfo {
            buffer: &buffer,
            layout: gpu::TexelCopyBufferLayout {
                bytes_per_row: Some(stride),
                ..Default::default()
            },
        },
        size,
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
    let mut data = Vec::with_capacity(row as usize * size.height as usize);
    for line in slice.get_mapped_range()?.chunks_exact(stride as usize) {
        data.extend_from_slice(&line[..row as usize]);
    }
    if bgra {
        for pixel in data.as_chunks_mut::<4>().0 {
            pixel.swap(0, 2);
        }
    }
    buffer.unmap();
    Ok(data)
}
