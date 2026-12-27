//! An offscreen test host. All synchronous GPU waits and readbacks stay here.
use nsh_gpu::{GpuContext, GpuFrame, GpuFrameParts, GpuRenderer};
mod common;
#[path = "common/reef.rs"]
mod reef;
use std::{
    fs::File,
    sync::{Arc, mpsc},
    time::Duration,
};
use tide3d::{Frame, Renderer, nsh::View};
use tide3d::{
    Mesh,
    mesh::PerspectiveCamera,
    nsh::{MeshScene, MeshView},
};
use tide3d_gltf::Model;
use wgpu as gpu;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
struct Host {
    device: gpu::Device,
    queue: gpu::Queue,
}
enum Path<'a> {
    Direct(&'a mut Renderer),
    Nsh(&'a mut dyn GpuRenderer, Duration),
    Reef(&'a mut reef::Reef, f32, f32),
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
            Path::Reef(reef, time, yaw) => reef.draw(
                Frame {
                    device,
                    queue: &self.queue,
                    target: &target,
                    format,
                    size: (width, height),
                    encoder: &mut encoder,
                },
                time,
                yaw,
                0.12,
                1.,
            )?,
            Path::Nsh(view, time) => {
                let mut events = Vec::new();
                let mut frame = GpuFrame::new(GpuFrameParts::new(
                    device,
                    &self.queue,
                    &target,
                    format,
                    (width, height),
                    1.,
                    time,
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
        let b = host.read(Path::Nsh(&mut view, Duration::ZERO), (w, h), fmt)?;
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
    check_animation(&host)?;
    Ok(())
}

struct Fish(Model);
impl MeshScene for Fish {
    fn meshes(&self) -> &[Mesh] {
        self.0.meshes()
    }
    fn sample(&mut self, seconds: f32) -> std::result::Result<(), String> {
        self.0.sample(seconds % self.0.duration())
    }
    fn camera(&self, yaw: f32, aspect: f32) -> PerspectiveCamera {
        reef::camera(yaw, 0.12, 1., aspect)
    }
}

fn check_animation(host: &Host) -> Result<()> {
    let bytes = include_bytes!("data/reef.glb");
    let mut reef = reef::Reef::new(&host.device, &host.queue, bytes)?;
    let mut view = MeshView::new(Fish(Model::from_glb(bytes)?));
    let context = GpuContext::new(&host.device, &host.queue);
    // Mount through the same type-erased source as gpu_view().renderer(...).
    // Creating a second renderer reproduces a fresh component mount.
    let source = nsh_gpu::renderer_source(move || {
        MeshView::new(Fish(Model::from_glb(bytes).expect("reef fixture")))
    });
    let size = (384, 240);
    let format = gpu::TextureFormat::Rgba8Unorm;
    let initial = host.read(Path::Reef(&mut reef, 0., 0.), size, format)?;
    for _ in 0..2 {
        let mut mounted = nsh_gpu::make_renderer(&source).expect("NSH renderer factory");
        mounted.prepare(&context);
        assert!(mounted.animating());
        let pose = host.read(
            Path::Nsh(mounted.as_mut(), Duration::from_secs(13)),
            size,
            format,
        )?;
        assert!(
            pose == initial,
            "fresh NSH mount must start at the initial pose"
        );
        mounted.set_prop("paused", Some(&serde_json::json!(true)));
        assert!(!mounted.animating());
    }
    println!("Two independent NSH renderer factory mounts matched the initial GLB pose.");
    let mut last = Vec::new();
    // The NSH host clock may skip many seconds while the view is detached.
    let samples = [
        (1000, 0, 0.),
        (1250, 250, 0.),
        (1750, 250, 0.),
        (1900, 250, 0.6),
        (4000, 250, 0.6),
        (4250, 500, 0.6),
        (9000, 500, 0.6),
        (9250, 750, 0.6),
    ];
    view.prepare(&context);
    for (i, (clock, elapsed, yaw)) in samples.into_iter().enumerate() {
        match i {
            2 => view.set_prop("paused", Some(&serde_json::json!(true))),
            3 => view.set_animated_number("yaw", yaw),
            4 => view.set_prop("paused", None),
            6 => {
                view.unmount();
                assert!(!view.animating());
                view.prepare(&context);
            }
            _ => {}
        }
        assert_eq!(view.animating(), !matches!(i, 2 | 3));
        let (size, format) = if i < 6 {
            ((640, 400), gpu::TextureFormat::Rgba8Unorm)
        } else {
            ((320, 480), gpu::TextureFormat::Bgra8Unorm)
        };
        let reference = host.read(
            Path::Reef(&mut reef, elapsed as f32 / 1000., yaw as f32),
            size,
            format,
        )?;
        let actual = host.read(
            Path::Nsh(&mut view, Duration::from_millis(clock)),
            size,
            format,
        )?;
        assert!(view.error().is_none(), "{:?}", view.error());
        assert_eq!(view.elapsed(), Duration::from_millis(elapsed));
        assert!(
            actual == reference,
            "different direct and NSH output at frame {i}"
        );
        assert!(
            actual
                .as_chunks::<4>()
                .0
                .iter()
                .filter(|p| p[0] > 150 && p[0] > p[1].saturating_add(40))
                .count()
                > 500,
            "missing fish"
        );
        if i > 0 && i != 6 {
            assert_eq!(
                actual == last,
                matches!(i, 2 | 4),
                "unexpected pose at frame {i}"
            );
        }
        last = actual;
    }
    // Clearing must release the renderer's strong reference to the texture.
    let image = reef.model.meshes()[0]
        .material
        .texture
        .as_ref()
        .unwrap()
        .clone();
    let before = Arc::strong_count(&image);
    reef.renderer.clear();
    assert!(Arc::strong_count(&image) < before);
    reef.renderer
        .upload(&host.device, &host.queue, reef.model.meshes())?;
    let reloaded = host.read(
        Path::Reef(&mut reef, 0.75, 0.6),
        (320, 480),
        gpu::TextureFormat::Bgra8Unorm,
    )?;
    assert!(last == reloaded);
    println!(
        "Animated GLB: 8 NSH frames match direct rendering through pause, yaw, resume, remount and resize. Reload matched."
    );
    Ok(())
}
