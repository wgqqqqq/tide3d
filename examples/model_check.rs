//! cargo run --release --locked --features models --example model_check
//! Read back real GLB placements and procedural geometry in the same depth pass.
use serde_json::json;
use std::sync::mpsc;
use tide3d::{Frame, prelude::*, wgpu as gpu};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const PATH: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/examples/data/reef.glb");
const REEF: &[u8] = include_bytes!("data/reef.glb");
const SIZE: gpu::Extent3d = gpu::Extent3d {
    width: 512,
    height: 320,
    depth_or_array_layers: 1,
};
const FORMAT: gpu::TextureFormat = gpu::TextureFormat::Rgba8Unorm;

struct Host {
    device: gpu::Device,
    queue: gpu::Queue,
    target: gpu::Texture,
    readback: gpu::Buffer,
}

impl Host {
    fn new() -> Result<Self> {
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
        let target = device.create_texture(&gpu::TextureDescriptor {
            label: Some("models and built-in geometry"),
            size: SIZE,
            mip_level_count: 1,
            sample_count: 1,
            dimension: gpu::TextureDimension::D2,
            format: FORMAT,
            usage: gpu::TextureUsages::RENDER_ATTACHMENT | gpu::TextureUsages::COPY_SRC,
            view_formats: &[],
        });
        let readback = device.create_buffer(&gpu::BufferDescriptor {
            label: Some("model pixels"),
            size: u64::from(SIZE.width * SIZE.height * 4),
            usage: gpu::BufferUsages::COPY_DST | gpu::BufferUsages::MAP_READ,
            mapped_at_creation: false,
        });
        Ok(Self {
            device,
            queue,
            target,
            readback,
        })
    }

    fn capture(&self, view: &mut SceneRenderer, app: &mut App) -> Result<Vec<u8>> {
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
        let (tx, rx) = mpsc::channel();
        let slice = self.readback.slice(..);
        slice.map_async(gpu::MapMode::Read, move |result| tx.send(result).unwrap());
        self.device.poll(gpu::PollType::wait_indefinitely())?;
        rx.recv()??;
        let pixels = slice.get_mapped_range()?.to_vec();
        self.readback.unmap();
        Ok(pixels)
    }
}

// The two fish stay in opposite halves, so we can test independent transforms
// and shared material edits without hardcoding a particular GPU's pixel colors.
fn changed(a: &[u8], b: &[u8]) -> [usize; 2] {
    let mut count = [0; 2];
    for (i, (x, y)) in a
        .as_chunks::<4>()
        .0
        .iter()
        .zip(b.as_chunks::<4>().0)
        .enumerate()
    {
        if x != y {
            count[(i % SIZE.width as usize) / (SIZE.width as usize / 2)] += 1;
        }
    }
    count
}

// Frame every accepted Khronos asset using its initial world-space bounds.
// Consecutive files share a renderer to exercise scene and texture replacement.
fn khronos(host: &Host) -> Result<()> {
    let manifest: serde_json::Value = serde_json::from_str(include_str!("../tools/khronos.json"))?;
    let mut view = SceneRenderer::new(&host.device);
    let empty = host.capture(&mut view, &mut App::new())?;
    let mut results = Vec::new();
    for item in manifest["samples"]
        .as_array()
        .ok_or("missing sample list")?
    {
        if item["expect"]["reject"].is_string() {
            continue;
        }
        let name = item["name"].as_str().ok_or("missing asset name")?;
        let bytes = std::fs::read(format!("target/khronos/{name}.glb"))
            .map_err(|e| format!("{e}. Prepare the samples using python3 tools/khronos.py"))?;
        let model = tide3d_gltf::Model::from_glb(&bytes)?;
        let mut lo = Vec3::splat(f32::INFINITY);
        let mut hi = -lo;
        for mesh in model.meshes() {
            for v in &mesh.vertices {
                let pos = mesh
                    .transform
                    .transform_point3(Vec3::from_array(v.position));
                lo = lo.min(pos);
                hi = hi.max(pos);
            }
        }
        drop(model);
        let center = (lo + hi) * 0.5;
        let r = (hi - lo).length() * 0.5;
        let eye = center + r * Vec3::new(0.85, 0.52, 2.8);
        let mut app = App::new();
        app.camera = PerspectiveCamera::new(42., r * 0.01, r * 10.);
        app.camera.eye = eye;
        app.camera.target = center;
        app.load_bytes(name, &bytes)?;
        app.gpu_driven = false;
        let direct = host.capture(&mut view, &mut app)?;
        let covered = changed(&empty, &direct).iter().sum::<usize>();
        assert!(covered > 0, "empty image for {name}");
        let batches = view.stats().batches;
        assert_eq!(item["expect"]["primitives"], batches);
        app.gpu_driven = true;
        for grouped in [false, true] {
            view.set_grouped_culling(grouped);
            let gpu = host.capture(&mut view, &mut app)?;
            assert!(view.gpu_driven(), "GPU visibility unsupported");
            assert_eq!(view.grouped_culling_active(), grouped && batches >= 16);
            assert_eq!(changed(&direct, &gpu), [0, 0], "{name} grouped={grouped}");
        }
        results.push(json!({"name":name, "coverage":covered,"batches":batches,
            "grouped":view.grouped_culling_active(),"different_pixels":0}));
    }
    assert!(!results.is_empty());
    println!(
        "{}",
        serde_json::to_string_pretty(&json!({"revision":manifest["revision"],
        "adapter":host.device.adapter_info().name,"size":[SIZE.width,SIZE.height],"models":results}))?
    );
    Ok(())
}

// Exercise the public scene API, including the dependency between animated
// geometry and color when the static visibility commands come from cache.
fn runtime(host: &Host) -> Result<()> {
    use tide3d::driven::{RenderPath, Stage};
    let mut view = SceneRenderer::new(&host.device);
    let mut app = App::new();
    app.camera = PerspectiveCamera::new(46., 0.1, 80.).at(0., 0., 9.);
    let blank = host.capture(&mut view, &mut app)?;
    let wall = app.add(Object::plane(0x104f70).at(0., 0., 2.).scale(24., 24., 1.));
    let solid = host.capture(&mut view, &mut app)?;
    // Distinct assets intentionally exercise the single-mesh command table.
    for i in 0..4 {
        let fish = app.load_bytes(&format!("reef-{i}"), REEF)?;
        app.object(fish)
            .set_position(i as f32 * 2.4 - 3.6, -1.55, 0.)
            .set_scale(0.52, 0.52, 0.52);
    }
    let school = pollster::block_on(app.load_crowd(PATH, 3, |i| {
        let placement = Instance::new(0xffda97)
            .at(3. * i as f32 - 3., 1.3, 0.)
            .scale(0.66, 0.66, 0.66);
        (
            placement,
            Playback {
                offset: i as f32 * 0.4,
                speed: 1. + i as f32 * 0.2,
            },
        )
    }))?;
    app.occlusion_culling = true;
    assert!(host.capture(&mut view, &mut app)? == solid);
    let path = view.frame_graph().path;
    assert_eq!(path, RenderPath::HiZ);
    assert_eq!(view.frame_graph().crowd_actors, 3);
    assert_eq!(view.frame_graph().crowd_draws, 1);
    for z in [2., -3., 8.94] {
        // Move the wall through the near clip and partially uncover the fish.
        for x in [0., 12., -12.5, 28.] {
            app.object(wall).set_position(x, 0., z);
            app.gpu_driven = true;
            let gpu = host.capture(&mut view, &mut app)?;
            app.gpu_driven = false;
            let direct = host.capture(&mut view, &mut app)?;
            assert_eq!(changed(&direct, &gpu), [0, 0], "wall x={x} z={z}");
        }
    }
    app.gpu_driven = true;
    let still = host.capture(&mut view, &mut app)?;
    app.animation_time = 0.375;
    let swam = host.capture(&mut view, &mut app)?;
    assert_eq!(
        view.frame_graph().stages(),
        [Stage::Animation, Stage::Color]
    );
    let animated_pixels = changed(&still, &swam).iter().sum::<usize>();
    assert!(animated_pixels > 0);
    app.object(school).set_position(1.2, 0., 0.);
    let moved = host.capture(&mut view, &mut app)?;
    assert!(moved != swam);
    app.object(school).set_visible(false);
    let hidden = host.capture(&mut view, &mut app)?;
    assert!(hidden != moved);
    assert_eq!(view.frame_graph().crowd_draws, 0);
    app.scene = Scene::new();
    assert!(host.capture(&mut view, &mut app)? == blank);
    assert_eq!(view.frame_graph().crowd_actors, 0);
    assert!(!view.grouped_culling_active());
    println!(
        "{}",
        json!({"adapter":host.device.adapter_info().name,"path":format!("{path:?}"),
        "wall_positions":12,"different_pixels":0,"actors":3,"animated_pixels":animated_pixels,
        "cache_reuse":true,"shared_depth":true,"scene_reset":true})
    );
    Ok(())
}

fn main() -> Result<()> {
    let host = Host::new()?;
    if std::env::args().nth(1).as_deref() == Some("--runtime") {
        return runtime(&host);
    }
    if std::env::args().nth(1).as_deref() == Some("--khronos") {
        return khronos(&host);
    }
    let mut view = SceneRenderer::new(&host.device);
    let mut app = App::new();
    app.camera = PerspectiveCamera::new(42., 0.1, 100.).at(0., 0., 8.);
    app.lod_pixels = 0.;
    let empty = host.capture(&mut view, &mut app)?;
    let plain = app.add_material(StandardMaterial::new().unlit());
    let panel = app.add(
        Object::plane(0x244669)
            .material(plain)
            .scale(20., 20., 1.)
            .at(0., 0., -2.),
    );
    let backdrop = host.capture(&mut view, &mut app)?;
    assert!(changed(&empty, &backdrop).iter().all(|&n| n > 70_000));

    let left = pollster::block_on(app.load(PATH))?;
    let right = pollster::block_on(app.load(PATH))?;
    assert_ne!(left, right);
    let models = app.model_stats();
    assert_eq!(
        (models.assets, models.cache_hits, models.placements),
        (1, 1, 2)
    );
    let material = app.model_material(left, 0).ok_or("Missing body material")?;
    assert_eq!(app.model_material(right, 0), Some(material));
    for (node, x) in [(left, -2.2), (right, 2.2)] {
        app.object(node)
            .set_scale(0.7, 0.7, 0.7)
            .set_position(x, 0., 0.);
    }
    let both = host.capture(&mut view, &mut app)?;
    let gpu = view.gpu_driven();
    let stats = view.stats();
    assert_eq!(stats.instances, 2 * models.primitives + 1);
    assert_eq!(stats.batches, models.primitives + 1);
    assert_eq!(stats.draw_calls, stats.batches);
    if gpu {
        assert_eq!(view.classified_batches(), models.primitives);
    }
    let visible = changed(&backdrop, &both);
    assert!(visible.iter().all(|&n| n > 2_000));

    let original = *app.material(material);
    *app.material(material) = StandardMaterial::new().color(0x33ffe1).unlit();
    let edited = host.capture(&mut view, &mut app)?;
    let edited_pixels = changed(&both, &edited);
    assert!(edited_pixels.iter().all(|&n| n > 1_000));
    let bytes = view.lighting_bytes();
    let classified = view.classified_batches();
    assert_eq!((bytes, view.uploaded_bytes(), classified), (48, 0, 0));
    assert_eq!(view.stats(), stats);
    app.gpu_driven = false;
    let direct = host.capture(&mut view, &mut app)?;
    assert!(!view.gpu_driven());
    let delta = changed(&edited, &direct).into_iter().sum::<usize>();
    assert_eq!(delta, 0, "direct and indirect GLB rendering diverged");
    app.gpu_driven = true;
    *app.material(material) = original;

    app.object(left).set_position(-2.2, 1., 0.);
    let moved = host.capture(&mut view, &mut app)?;
    let [moved_left, moved_right] = changed(&both, &moved);
    assert!(moved_left > 2_000);
    assert_eq!(moved_right, 0);
    // The plane is drawn first. Moving it in front must hide both models,
    // including the one whose transform was just edited.
    app.object(panel).set_position(0., 0., 2.);
    let covered = host.capture(&mut view, &mut app)?;
    assert_eq!(changed(&backdrop, &covered), [0, 0]);
    assert_eq!(view.stats(), stats);
    app.object(panel).set_position(0., 0., -2.);
    app.object(left).set_visible(false);
    let one = host.capture(&mut view, &mut app)?;
    assert_eq!(changed(&backdrop, &one), [0, visible[1]]);
    assert_eq!(view.stats().instances, models.primitives + 1);
    app.object(right).set_visible(false);
    assert_eq!(
        changed(&backdrop, &host.capture(&mut view, &mut app)?),
        [0, 0]
    );
    assert_eq!(view.stats().instances, 1);

    // Replace a populated scene, then reattach the cached model without bytes.
    app.object(right).set_visible(true);
    assert_eq!(changed(&one, &host.capture(&mut view, &mut app)?), [0, 0]);
    app.scene = Scene::new();
    assert_eq!(changed(&empty, &host.capture(&mut view, &mut app)?), [0, 0]);
    assert_eq!(
        (app.model_stats().placements, view.stats().instances),
        (0, 0)
    );
    assert!(app.model_material(right, 0).is_none());
    app.load_bytes(PATH, &[])?;
    assert_eq!(app.model_stats().cache_hits, 2);
    let restored = host.capture(&mut view, &mut app)?;
    assert!(changed(&empty, &restored).iter().all(|&n| n > 2_000));
    // A separate app forces the in-memory decoder and a fresh model ID.
    let mut embedded = App::new();
    embedded.camera = app.camera;
    embedded.lod_pixels = 0.;
    embedded.load_bytes("embedded", REEF)?;
    assert_eq!(
        changed(&restored, &host.capture(&mut view, &mut embedded)?),
        [0, 0]
    );
    assert_eq!(view.stats().instances, models.primitives);

    println!(
        "{}",
        json!({
            "adapter":host.device.adapter_info().name, "gpu_driven":gpu,
            "assets":models.assets, "cache_hits":models.cache_hits, "placements":models.placements,
            "primitives":models.primitives, "draws":stats.draw_calls, "visible_pixels":visible,
            "material_bytes":bytes, "material_pixels":edited_pixels, "classified_after_edit":classified,
            "changed_pixels_full_detail":delta, "shared_depth":true, "scene_switch":true
        })
    );
    Ok(())
}
