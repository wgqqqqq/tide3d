//! cargo run --release --locked --example scene_check
//! Exercise App through its headless SceneRenderer using a host-owned device.
use serde_json::{Value, json};
use std::{sync::mpsc, time::Instant};
use tide3d::{Frame, Instance, prelude::*, wgpu as gpu};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const SIZE: (u32, u32) = (320, 192);
const FORMAT: gpu::TextureFormat = gpu::TextureFormat::Rgba8Unorm;
const STRIDE: usize = size_of::<Instance>();

struct View {
    device: gpu::Device,
    queue: gpu::Queue,
    target: gpu::TextureView,
    renderer: SceneRenderer,
}

impl View {
    fn record(&mut self, app: &mut App) -> Result<gpu::CommandBuffer> {
        let encoder = self.encoder(app)?;
        Ok(encoder.finish())
    }

    fn encoder(&mut self, app: &mut App) -> Result<gpu::CommandEncoder> {
        let mut encoder = self.device.create_command_encoder(&Default::default());
        self.renderer.render(
            Frame {
                device: &self.device,
                queue: &self.queue,
                encoder: &mut encoder,
                target: &self.target,
                size: SIZE,
                format: FORMAT,
            },
            app,
        )?;
        Ok(encoder)
    }

    // Active batches keep their upload order even when scene insertion order changes.
    fn check(
        &mut self,
        app: &mut App,
        uploaded: usize,
        instances: usize,
        expected: &[[u32; 2]],
    ) -> Result<()> {
        let mut encoder = self.encoder(app)?;
        let stats = self.renderer.stats();
        assert_eq!(self.renderer.uploaded_bytes(), uploaded);
        assert_eq!(stats.instances, instances);
        assert_eq!(stats.batches, expected.len());
        let gpu = self.renderer.gpu_driven();
        // This fixture uses exactly one sphere batch whenever it is nonempty.
        let extra = usize::from(gpu && app.lod_pixels > 0. && !expected.is_empty());
        assert_eq!(stats.draw_calls, stats.batches + extra);
        let staging = self.device.create_buffer(&gpu::BufferDescriptor {
            label: Some("scene draw counts"),
            size: size_of_val(expected).max(8) as u64,
            usage: gpu::BufferUsages::MAP_READ | gpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        assert_eq!(self.renderer.copy_draw_counts(&mut encoder, &staging), gpu);
        self.queue.submit([encoder.finish()]);
        if gpu && !expected.is_empty() {
            let (tx, rx) = mpsc::channel();
            let slice = staging.slice(..);
            slice.map_async(gpu::MapMode::Read, move |result| tx.send(result).unwrap());
            self.device.poll(gpu::PollType::wait_indefinitely())?;
            rx.recv()??;
            let data = slice.get_mapped_range()?;
            assert_eq!(bytemuck::cast_slice::<u8, [u32; 2]>(&data), expected);
        }
        Ok(())
    }

    fn measure(&mut self) -> Result<Value> {
        const WARMUP: usize = 5;
        const SAMPLES: usize = 40;
        let mut app = App::new();
        app.camera = camera(5.);
        // A separate geometry batch can stay entirely resident while the ball spins.
        for i in 0..60_000 {
            let x = (i % 300) as f32 - 150.;
            let y = (i / 300) as f32 - 100.;
            app.add(Object::cube(0x20809a).at(x * 1.2, y * 1.2, -2.));
        }
        let ball = app.add(Object::sphere(0xf48844));
        let mut submit = |view: &mut View| -> Result<()> {
            app.object(ball).rotate_y(0.017);
            let commands = view.record(&mut app)?;
            view.queue.submit([commands]);
            Ok(())
        };
        submit(self)?;
        assert_eq!(self.renderer.uploaded_bytes(), 60_001 * STRIDE);
        let stats = self.renderer.stats();
        assert_eq!((stats.instances, stats.batches), (60_001, 2));
        for _ in 0..WARMUP {
            submit(self)?;
        }
        self.device.poll(gpu::PollType::wait_indefinitely())?;
        let mut micros = [0.; SAMPLES];
        let start = Instant::now();
        for t in &mut micros {
            let before = Instant::now();
            submit(self)?;
            *t = before.elapsed().as_secs_f64() * 1e6;
            assert_eq!(self.renderer.uploaded_bytes(), STRIDE);
        }
        self.device.poll(gpu::PollType::wait_indefinitely())?;
        let complete_ms = start.elapsed().as_secs_f64() * 1000.;
        micros.sort_unstable_by(f64::total_cmp);
        let percentile = |p: usize| micros[(p * SAMPLES).div_ceil(100) - 1];
        Ok(json!({
            "size":[SIZE.0,SIZE.1], "static_boxes":60000, "rotating_spheres":1,
            "warmup":WARMUP, "samples":SAMPLES, "instance_bytes_per_edit":STRIDE,
            "draw_calls":stats.draw_calls, "gpu_driven":self.renderer.gpu_driven(),
            "host_update_encode_submit_us":{"p50":percentile(50),"p95":percentile(95)},
            "all_samples_including_final_wait_ms":complete_ms
        }))
    }
}

fn camera(z: f32) -> PerspectiveCamera {
    PerspectiveCamera::new(50., 0.1, 200.).at(0., 0., z)
}

fn main() -> Result<()> {
    let adapter =
        pollster::block_on(gpu::Instance::default().request_adapter(&Default::default()))?;
    let info = adapter.get_info();
    let (device, queue) = pollster::block_on(adapter.request_device(&Default::default()))?;
    let target = device
        .create_texture(&gpu::TextureDescriptor {
            label: Some("App scene check"),
            size: gpu::Extent3d {
                width: SIZE.0,
                height: SIZE.1,
                depth_or_array_layers: 1,
            },
            format: FORMAT,
            usage: gpu::TextureUsages::RENDER_ATTACHMENT,
            sample_count: 1,
            mip_level_count: 1,
            dimension: gpu::TextureDimension::D2,
            view_formats: &[],
        })
        .create_view(&Default::default());
    let renderer = SceneRenderer::new(&device);
    let mut view = View {
        device,
        queue,
        target,
        renderer,
    };
    let mut app = App::new();
    let capable = view.renderer.gpu_driven();
    app.set_render_mode(RenderMode::GpuDriven);
    app.camera = camera(4.);
    app.lod_pixels = 24.;
    let group = app.add(Object::group());
    let movable = app.add_to(group, Object::cube(0xee8844).at(-1., 0., 0.));
    app.add_to(group, Object::cube(0x33dd88).at(1., 0., 0.));
    app.add(Object::sphere(0x44aabb));
    let all = [[2, 0], [1, 0]];
    view.check(&mut app, 3 * STRIDE, 3, &all)?;
    app.camera = camera(80.);
    view.check(&mut app, 0, 3, &[[2, 0], [0, 1]])?;
    app.lod_pixels = 0.;
    view.check(&mut app, 0, 3, &all)?;
    app.camera = camera(4.);
    app.lod_pixels = 24.;
    app.object(movable).set_position(-25., 0., 0.);
    let visible = [[1, 0], [1, 0]];
    view.check(&mut app, STRIDE, 3, &visible)?;
    app.object(group).set_visible(false);
    view.check(&mut app, 0, 1, &[[1, 0]])?;
    app.object(group).set_visible(true);
    view.check(&mut app, 2 * STRIDE, 3, &visible)?;
    app.gpu_driven = false;
    view.check(&mut app, 0, 3, &visible)?;
    assert!(!view.renderer.gpu_driven());
    app.gpu_driven = true;
    view.check(&mut app, 0, 3, &visible)?;
    assert_eq!(view.renderer.gpu_driven(), capable);

    let valid = app.camera;
    app.camera.eye = app.camera.target;
    assert!(view.encoder(&mut app).is_err());
    app.camera = valid;
    view.check(&mut app, 0, 3, &visible)?;

    // Switch scenes while reusing the sphere geometry. Missing box data must
    // disappear. A failed replacement must allow recovery to the old scene.
    let mut second = App::new();
    second.camera = camera(4.);
    let other = second.add(Object::sphere(0xff44aa));
    view.check(&mut second, STRIDE, 1, &[[1, 0]])?;
    assert!(
        !view.renderer.gpu_driven(),
        "Auto must reconsider a new small scene"
    );
    second.set_render_mode(RenderMode::GpuDriven);
    view.check(&mut second, 0, 1, &[[1, 0]])?;
    assert_eq!(view.renderer.gpu_driven(), capable);
    second.set_render_mode(RenderMode::Auto);
    view.check(&mut second, 0, 1, &[[1, 0]])?;
    assert!(!view.renderer.gpu_driven());
    second.object(other).set_position(f32::NAN, 0., 0.);
    assert!(view.encoder(&mut second).is_err());
    view.check(&mut app, 3 * STRIDE, 3, &visible)?;
    view.check(&mut App::new(), 0, 0, &[])?;

    let timing = view.measure()?;
    assert_eq!(view.renderer.gpu_driven(), capable, "Auto on a large scene");
    println!(
        "{}",
        json!({
            "adapter":info.name,"backend":format!("{:?}",info.backend),
            "gpu_driven":capable, "camera_only_instance_bytes":0,
            "single_object_instance_bytes":STRIDE,"toggle":true,
            "scene_switch":true,"invalid_camera_rejected":true,"batch_visibility":true,
            "failed_replacement_recovered":true, "timing":timing
        })
    );
    Ok(())
}
