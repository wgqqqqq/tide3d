//! cargo run --release --locked --example million_scene
//! Check sparse scene edits and compare visibility caching on the same GPU.
use serde_json::{Value, json};
use std::{sync::mpsc, time::Instant};
use tide3d::{Frame, SyncStats, prelude::*, wgpu as gpu};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const FORMAT: gpu::TextureFormat = gpu::TextureFormat::Rgba8Unorm;
const SIDE: u32 = 256;
const COUNT: usize = 1_000_000;
const LAST: usize = COUNT - 1;
const VISIBLE: u32 = 64 * 64;
const FULL: SyncStats = SyncStats {
    bytes: COUNT * size_of::<Instance>(),
    writes: 1,
    allocations: 0,
    scanned: COUNT,
    sparse: 0,
};
const PAIR: SyncStats = SyncStats {
    bytes: 2 * size_of::<Instance>(),
    writes: 2,
    allocations: 0,
    scanned: 0,
    sparse: 2,
};

// Put record zero and the last record in view while preserving a regular grid.
fn plane(index: usize) -> Instance {
    let cell = match index {
        0 => 499_489,
        499_489 => 0,
        LAST => 500_510,
        500_510 => LAST,
        i => i,
    };
    let x = (cell % 1000) as f32 - 499.5;
    let y = (cell / 1000) as f32 - 499.5;
    Instance::new(0x4080c0).scale(0.75, 0.75, 1.).at(x, y, 0.)
}

fn camera(x: f32) -> PerspectiveCamera {
    PerspectiveCamera::new(90., 0.1, 100.)
        .at(x, 0., 32.)
        .looking_at(x, 0., 0.)
}

struct View {
    device: gpu::Device,
    queue: gpu::Queue,
    texture: gpu::Texture,
    target: gpu::TextureView,
    renderer: SceneRenderer,
    checks: Vec<Value>,
}

impl View {
    fn encode(&mut self, app: &mut App) -> Result<gpu::CommandEncoder> {
        let mut encoder = self.device.create_command_encoder(&Default::default());
        self.renderer.render(
            Frame {
                device: &self.device,
                queue: &self.queue,
                encoder: &mut encoder,
                target: &self.target,
                size: (SIDE, SIDE),
                format: FORMAT,
            },
            app,
        )?;
        Ok(encoder)
    }

    // Read two indirect counters and the pixels under both edited records.
    // None means the entire set is hidden, so no draw command is active.
    fn check(
        &mut self,
        app: &mut App,
        name: &str,
        expected: SyncStats,
        visible: Option<u32>,
        reclassify: bool,
    ) -> Result<[u32; 2]> {
        let mut encoder = self.encode(app)?;
        let gpu = self.renderer.gpu_driven();
        let stats = self.renderer.stats();
        let sync = self.renderer.sync_stats();
        let active = usize::from(visible.is_some());
        let classified = self.renderer.classified_batches();
        assert_eq!(stats.instances, active * COUNT, "{name}");
        assert_eq!(
            (stats.batches, stats.draw_calls),
            (active, active),
            "{name}"
        );
        assert_eq!(sync, expected, "{name}");
        assert_eq!(classified, usize::from(gpu && reclassify), "{name}");

        let staging = self.device.create_buffer(&gpu::BufferDescriptor {
            label: Some("million scene check"),
            size: 16,
            usage: gpu::BufferUsages::COPY_DST | gpu::BufferUsages::MAP_READ,
            mapped_at_creation: false,
        });
        let read_counts = gpu && visible.is_some();
        if read_counts {
            assert!(self.renderer.copy_draw_counts(&mut encoder, &staging));
        }
        // The camera projects four pixels per unit at z=0. Centers are at
        // (-10.5, -0.5) and (10.5, 0.5), with Y flipped in texture space.
        for (offset, x, y) in [(8, 86, 130), (12, 170, 126)] {
            let mut source = self.texture.as_image_copy();
            source.origin = gpu::Origin3d { x, y, z: 0 };
            encoder.copy_texture_to_buffer(
                source,
                gpu::TexelCopyBufferInfo {
                    buffer: &staging,
                    layout: gpu::TexelCopyBufferLayout {
                        offset,
                        bytes_per_row: None,
                        rows_per_image: None,
                    },
                },
                gpu::Extent3d {
                    width: 1,
                    height: 1,
                    depth_or_array_layers: 1,
                },
            );
        }
        self.queue.submit([encoder.finish()]);
        let (tx, rx) = mpsc::channel();
        let slice = staging.slice(..);
        slice.map_async(gpu::MapMode::Read, move |result| tx.send(result).unwrap());
        self.device.poll(gpu::PollType::wait_indefinitely())?;
        rx.recv()??;
        let data = slice.get_mapped_range()?;
        let words = bytemuck::cast_slice::<u8, u32>(&data);
        if read_counts {
            assert_eq!(words[0], visible.unwrap(), "{name}");
            assert_eq!(words[1], 0, "{name}");
        }
        self.checks.push(json!({
            "frame": name, "instances": stats.instances,
            "visible_gpu": read_counts.then_some(words[0]),
            "classified_batches": classified, "lighting_bytes": self.renderer.lighting_bytes(),
            "bytes": sync.bytes, "writes": sync.writes, "allocations": sync.allocations,
            "scanned": sync.scanned, "sparse": sync.sparse
        }));
        Ok([words[2], words[3]])
    }

    fn verify(&mut self, app: &mut App, field: NodeId) -> Result<()> {
        let none = SyncStats::default();
        let all = Some(VISIBLE);
        let first = SyncStats {
            allocations: 1,
            ..FULL
        };
        let initial = self.check(app, "initial", first, all, true)?;
        assert_eq!(initial, self.check(app, "unchanged", none, all, false)?);
        app.instanced(field)
            .set_color_at(0, 0xff8844)
            .set_color_at(LAST, 0x88ff44);
        let colored = self.check(app, "color", PAIR, all, false)?;
        assert_ne!(initial[0], colored[0]);
        assert_ne!(initial[1], colored[1]);

        let material = app.add_material(StandardMaterial::new().unlit());
        app.instanced(field)
            .set_material_at(0, material)
            .set_material_at(LAST, material);
        let assigned = self.check(app, "material_id", PAIR, all, false)?;
        *app.material(material) = StandardMaterial::new().unlit().color(0x4488ff);
        let tinted = self.check(app, "shared_material", none, all, false)?;
        assert!(self.renderer.lighting_bytes() > 0);
        assert_ne!(assigned[0], tinted[0]);
        assert_ne!(assigned[1], tinted[1]);

        app.instanced(field)
            .set_position_at(0, -90., 0., 0.)
            .set_position_at(LAST, 90., 0., 0.);
        let background = self.check(app, "position", PAIR, Some(VISIBLE - 2), true)?;
        assert_ne!(background, tinted);
        app.camera = camera(1000.);
        assert_eq!(background, self.check(app, "camera", none, Some(0), true)?);
        app.camera = camera(0.);
        self.check(app, "camera_return", none, Some(VISIBLE - 2), true)?;
        app.instanced(field)
            .set_position_at(0, -10.5, -0.5, 0.)
            .set_position_at(LAST, 10.5, 0.5, 0.);
        assert_eq!(tinted, self.check(app, "position_return", PAIR, all, true)?);
        app.object(field).set_visible(false);
        assert_eq!(background, self.check(app, "hidden", none, None, false)?);
        app.object(field).set_visible(true);
        assert_eq!(tinted, self.check(app, "restored", FULL, all, true)?);
        self.renderer.set_visibility_cache(false);
        assert_eq!(tinted, self.check(app, "cache_off", none, all, true)?);
        assert_eq!(tinted, self.check(app, "cache_off_again", none, all, true)?);
        self.renderer.set_visibility_cache(true);
        assert_eq!(tinted, self.check(app, "cache_on", none, all, true)?);
        assert_eq!(tinted, self.check(app, "reused", none, all, false)?);
        Ok(())
    }

    fn measure(&mut self, app: &mut App, field: NodeId) -> Result<[Value; 2]> {
        const WARMUP: usize = 4;
        const FRAMES: usize = 12;
        let mut times = [Vec::new(), Vec::new()];
        let mut total_ms = [0.; 2];
        let gpu = self.renderer.gpu_driven();
        // ABBA order gives each path two runs. Prime the cache outside the
        // measured region and drain the GPU only at block boundaries.
        for mode in [0, 1, 1, 0] {
            self.renderer.set_visibility_cache(mode == 1);
            for frame in 0..WARMUP + FRAMES {
                if frame == WARMUP {
                    self.device.poll(gpu::PollType::wait_indefinitely())?;
                }
                let start = Instant::now();
                let bit = (frame % 2) as u32;
                app.instanced(field)
                    .set_color_at(0, 0x102030 + bit * 0xcc0000)
                    .set_color_at(LAST, 0x203040 + bit * 0x00cc00);
                let encoder = self.encode(app)?;
                self.queue.submit([encoder.finish()]);
                let submitted = start.elapsed().as_secs_f64();
                assert_eq!(self.renderer.sync_stats(), PAIR);
                let classified = usize::from(gpu && (mode == 0 || frame == 0));
                assert_eq!(self.renderer.classified_batches(), classified);
                if frame >= WARMUP {
                    times[mode].push(submitted * 1e6);
                    if frame + 1 == WARMUP + FRAMES {
                        self.device.poll(gpu::PollType::wait_indefinitely())?;
                    }
                    total_ms[mode] += start.elapsed().as_secs_f64() * 1000.;
                }
            }
        }
        Ok(std::array::from_fn(|mode| {
            let samples = &mut times[mode];
            samples.sort_unstable_by(f64::total_cmp);
            let percentile = |p: usize| samples[(p * samples.len()).div_ceil(100) - 1];
            json!({
                "visibility_cache": mode == 1, "samples": samples.len(),
                "warmup_per_block": WARMUP, "frames_per_block": FRAMES,
                "classified_batches_per_frame": usize::from(gpu && mode == 0),
                "bytes": PAIR.bytes, "scanned": PAIR.scanned, "sparse": PAIR.sparse,
                "host_update_encode_submit_us": {"p50": percentile(50), "p95": percentile(95)},
                "ms_per_frame_including_block_wait": total_ms[mode] / samples.len() as f64,
            })
        }))
    }
}

fn main() -> Result<()> {
    let adapter =
        pollster::block_on(gpu::Instance::default().request_adapter(&Default::default()))?;
    let info = adapter.get_info();
    let (device, queue) = pollster::block_on(adapter.request_device(&Default::default()))?;
    let texture = device.create_texture(&gpu::TextureDescriptor {
        label: Some("million scene"),
        size: gpu::Extent3d {
            width: SIDE,
            height: SIDE,
            depth_or_array_layers: 1,
        },
        format: FORMAT,
        usage: gpu::TextureUsages::RENDER_ATTACHMENT | gpu::TextureUsages::COPY_SRC,
        sample_count: 1,
        mip_level_count: 1,
        dimension: gpu::TextureDimension::D2,
        view_formats: &[],
    });
    let target = texture.create_view(&Default::default());
    let renderer = SceneRenderer::new(&device);
    let mut view = View {
        device,
        queue,
        texture,
        target,
        renderer,
        checks: vec![],
    };
    let mut app = App::new();
    app.camera = camera(0.);
    let start = Instant::now();
    let field = app.add_instances(Geometry::Plane, COUNT, plane);
    let creation_ms = start.elapsed().as_secs_f64() * 1000.;
    view.verify(&mut app, field)?;
    let timing = view.measure(&mut app, field)?;
    println!(
        "{}",
        json!({
            "adapter":info.name, "backend":format!("{:?}", info.backend),
            "gpu_driven":view.renderer.gpu_driven(), "size":[SIDE,SIDE],
            "planes": COUNT, "creation_ms":creation_ms,
            "checks":view.checks, "timing":timing
        })
    );
    Ok(())
}
