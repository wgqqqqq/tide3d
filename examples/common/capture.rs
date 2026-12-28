//! Shared RGBA8 render target. Choose a width divisible by 64 for row alignment.
use super::SIZE;
type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
#[cfg(not(target_arch = "wasm32"))]
use std::sync::mpsc;
use tide3d::{App, Frame, SceneRenderer, wgpu as gpu};
const FORMAT: gpu::TextureFormat = gpu::TextureFormat::Rgba8Unorm;

pub struct Host {
    pub device: gpu::Device,
    pub queue: gpu::Queue,
    target: gpu::Texture,
    readback: gpu::Buffer,
}

impl Host {
    #[cfg(not(target_arch = "wasm32"))]
    pub fn new() -> Result<Self> {
        let adapter =
            pollster::block_on(gpu::Instance::default().request_adapter(&Default::default()))?;
        let limits = adapter.limits();
        let required_limits = if gpu::Limits::default().check_limits(&limits) {
            gpu::Limits::default()
        } else {
            gpu::Limits::downlevel_webgl2_defaults()
                .using_resolution(limits.clone())
                .using_alignment(limits)
        };
        let (device, queue) = pollster::block_on(adapter.request_device(&gpu::DeviceDescriptor {
            required_limits,
            ..Default::default()
        }))?;
        Ok(Self::on_device(device, queue))
    }

    pub fn on_device(device: gpu::Device, queue: gpu::Queue) -> Self {
        let target = device.create_texture(&gpu::TextureDescriptor {
            label: Some("scene readback"),
            size: SIZE,
            mip_level_count: 1,
            sample_count: 1,
            dimension: gpu::TextureDimension::D2,
            format: FORMAT,
            usage: gpu::TextureUsages::RENDER_ATTACHMENT | gpu::TextureUsages::COPY_SRC,
            view_formats: &[],
        });
        let readback = device.create_buffer(&gpu::BufferDescriptor {
            label: Some("scene pixels"),
            size: u64::from(SIZE.width * SIZE.height * 4),
            usage: gpu::BufferUsages::COPY_DST | gpu::BufferUsages::MAP_READ,
            mapped_at_creation: false,
        });
        Self {
            device,
            queue,
            target,
            readback,
        }
    }

    pub fn encode(&self, view: &mut SceneRenderer, app: &mut App) -> Result<gpu::CommandEncoder> {
        let mut encoder = self.device.create_command_encoder(&Default::default());
        view.render(
            Frame {
                device: &self.device,
                queue: &self.queue,
                encoder: &mut encoder,
                target: &self.target.create_view(&Default::default()),
                format: FORMAT,
                size: (SIZE.width, SIZE.height),
            },
            app,
        )?;
        Ok(encoder)
    }
    pub fn copy(&self, mut encoder: gpu::CommandEncoder) -> gpu::BufferSlice<'_> {
        encoder.copy_texture_to_buffer(
            self.target.as_image_copy(),
            gpu::TexelCopyBufferInfo {
                buffer: &self.readback,
                layout: gpu::TexelCopyBufferLayout {
                    bytes_per_row: Some(SIZE.width * 4),
                    ..Default::default()
                },
            },
            SIZE,
        );
        self.queue.submit([encoder.finish()]);
        self.readback.slice(..)
    }
    pub fn pixels(&self) -> Result<Vec<u8>> {
        let pixels = self.readback.slice(..).get_mapped_range()?.to_vec();
        self.readback.unmap();
        Ok(pixels)
    }
    #[cfg(not(target_arch = "wasm32"))]
    pub fn capture(&self, view: &mut SceneRenderer, app: &mut App) -> Result<Vec<u8>> {
        let encoder = self.encode(view, app)?;
        let slice = self.copy(encoder);
        let (tx, rx) = mpsc::channel();
        slice.map_async(gpu::MapMode::Read, move |result| {
            let _ = tx.send(result);
        });
        self.device.poll(gpu::PollType::wait_indefinitely())?;
        rx.recv()??;
        self.pixels()
    }
}
