//! Common fixed-size offscreen readback for native replay tests.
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
    const { assert!(STRIDE.is_multiple_of(gpu::COPY_BYTES_PER_ROW_ALIGNMENT)) };
    let buffer = device.create_buffer(&gpu::BufferDescriptor {
        label: Some("RGBA readback"),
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
