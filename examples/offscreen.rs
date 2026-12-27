//! An offscreen test host. All synchronous GPU waits and readbacks stay here.
use nsh_gpu::{GpuContext, GpuFrame, GpuFrameParts, GpuRenderer};
mod common;
use std::{
    fs::File,
    sync::{Arc, mpsc},
    time::Duration,
};
use tide3d::{Frame, Renderer, nsh::View};
use wgpu as gpu;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
struct Host {
    device: gpu::Device,
    queue: gpu::Queue,
}
enum Path<'a> {
    Direct(&'a mut Renderer),
    Nsh(&'a mut View),
}
impl Host {
    fn read(
        &self,
        path: Path<'_>,
        (width, height): (u32, u32),
        format: gpu::TextureFormat,
    ) -> Result<Vec<u8>> {
        let device = &self.device;
        let size = gpu::Extent3d {
            width,
            height,
            depth_or_array_layers: 1,
        };
        let texture = device.create_texture(&gpu::TextureDescriptor {
            label: Some("test target"),
            size,
            mip_level_count: 1,
            sample_count: 1,
            dimension: gpu::TextureDimension::D2,
            format,
            usage: gpu::TextureUsages::RENDER_ATTACHMENT | gpu::TextureUsages::COPY_SRC,
            view_formats: &[],
        });
        let target = texture.create_view(&Default::default());
        let mut encoder = device.create_command_encoder(&Default::default());
        match path {
            Path::Direct(renderer) => renderer.draw(
                Frame {
                    device,
                    queue: &self.queue,
                    target: &target,
                    format,
                    size: (width, height),
                    encoder: &mut encoder,
                },
                &common::camera(0., 1.),
            ),
            Path::Nsh(view) => {
                let mut events = Vec::new();
                let mut frame = GpuFrame::new(GpuFrameParts::new(
                    device,
                    &self.queue,
                    &target,
                    format,
                    (width, height),
                    1.,
                    Duration::ZERO,
                    &mut encoder,
                    &mut events,
                ));
                view.render(&mut frame);
            }
        }
        let row = (width * 4).next_multiple_of(gpu::COPY_BYTES_PER_ROW_ALIGNMENT);
        let staging = device.create_buffer(&gpu::BufferDescriptor {
            label: None,
            size: row as u64 * height as u64,
            usage: gpu::BufferUsages::COPY_DST | gpu::BufferUsages::MAP_READ,
            mapped_at_creation: false,
        });
        encoder.copy_texture_to_buffer(
            texture.as_image_copy(),
            gpu::TexelCopyBufferInfo {
                buffer: &staging,
                layout: gpu::TexelCopyBufferLayout {
                    offset: 0,
                    bytes_per_row: Some(row),
                    rows_per_image: None,
                },
            },
            size,
        );
        self.queue.submit([encoder.finish()]);
        let (tx, rx) = mpsc::channel();
        let slice = staging.slice(..);
        slice.map_async(gpu::MapMode::Read, move |status| tx.send(status).unwrap());
        device.poll(gpu::PollType::wait_indefinitely())?;
        rx.recv()??;
        let mut bytes = Vec::with_capacity((width * height * 4) as usize);
        for line in slice.get_mapped_range()?.chunks_exact(row as usize) {
            bytes.extend_from_slice(&line[..width as usize * 4]);
        }
        staging.unmap();
        if format == gpu::TextureFormat::Bgra8Unorm {
            for pixel in bytes.as_chunks_mut::<4>().0 {
                pixel.swap(0, 2)
            }
        }
        Ok(bytes)
    }
}
fn main() -> Result<()> {
    let mut scene = common::island();
    let instances = scene.instances();
    println!("{} boxes", instances.len());
    let instance = gpu::Instance::default();
    let adapter = pollster::block_on(instance.request_adapter(&Default::default()))?;
    let info = adapter.get_info();
    println!("{} / {:?}", info.name, info.backend);
    let (device, queue) = pollster::block_on(adapter.request_device(&Default::default()))?;
    let host = Host { device, queue };
    let mut direct = Renderer::with_finish(&host.device, common::FINISH);
    assert_eq!(
        direct.sync(&host.device, &host.queue, instances),
        std::mem::size_of_val(instances)
    );
    assert_eq!(direct.sync(&host.device, &host.queue, instances), 0);
    let mut view =
        View::new(Arc::from(instances), common::camera(0., 1.)).with_finish(common::FINISH);
    view.prepare(&GpuContext::new(&host.device, &host.queue));
    use gpu::TextureFormat::{Bgra8Unorm, Rgba8Unorm};
    let mut first = Vec::new();
    for (idx, (w, h, fmt)) in [
        (1440, 900, Rgba8Unorm),
        (455, 675, Rgba8Unorm),
        (1440, 900, Bgra8Unorm),
    ]
    .into_iter()
    .enumerate()
    {
        let a = host.read(Path::Direct(&mut direct), (w, h), fmt)?;
        let b = host.read(Path::Nsh(&mut view), (w, h), fmt)?;
        let different = a
            .as_chunks::<4>()
            .0
            .iter()
            .zip(b.as_chunks::<4>().0.iter())
            .filter(|(a, b)| a != b)
            .count();
        println!("{w}x{h} {fmt:?} direct vs GpuFrame: {different} differing pixels");
        assert_eq!(different, 0);
        assert!(
            a.as_chunks::<4>()
                .0
                .iter()
                .filter(|p| p[0] > 180 && p[1] < 115)
                .count()
                > 100,
            "missing lighthouse stripes"
        );
        if idx == 0 {
            first = a;
        } else if idx == 2 {
            let delta = first
                .iter()
                .zip(&a)
                .map(|(x, y)| x.abs_diff(*y))
                .max()
                .unwrap();
            println!("RGBA vs BGRA after channel swap: max byte delta {delta}");
            assert!(delta <= 1);
        }
    }
    let path = std::env::args()
        .nth(1)
        .unwrap_or_else(|| "coast.png".into());
    let mut png = png::Encoder::new(File::create(&path)?, 1440, 900);
    png.set_color(png::ColorType::Rgba);
    png.set_depth(png::BitDepth::Eight);
    png.write_header()?.write_image_data(&first)?;
    println!("Wrote {path}");
    Ok(())
}
