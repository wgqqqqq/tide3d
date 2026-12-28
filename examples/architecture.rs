//! Intel Sponza geometry benchmark. Run python3 tools/architecture.py first.
//! cargo run --release --locked --features models --example architecture
use serde_json::{Value, json};
use std::{fs, path::Path, sync::mpsc, time::Instant};
use tide3d::{Frame, Quat, driven::RenderPath, prelude::*, wgpu as gpu};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const SIDE: (u32, u32) = (1280, 720);
const FORMAT: gpu::TextureFormat = gpu::TextureFormat::Rgba8Unorm;
const WARMUP: usize = 4;
const FRAMES: usize = 36;

#[derive(Clone, Copy, PartialEq, Eq)]
enum Mode {
    Automatic,
    Direct,
    PerBatch,
    Grouped,
    Occlusion,
    Clusters,
    ClustersHiZ,
}
use Mode::*;

struct Bench {
    device: gpu::Device,
    queue: gpu::Queue,
    output: gpu::Texture,
    target: gpu::TextureView,
    renderer: SceneRenderer,
    app: App,
}

impl Bench {
    fn encode(&mut self, camera: PerspectiveCamera, mode: Mode) -> Result<gpu::CommandEncoder> {
        let driven = mode != Direct;
        self.renderer.set_grouped_culling(mode == Grouped);
        self.app.camera = camera;
        self.app.set_render_mode(match mode {
            Automatic => RenderMode::Auto,
            Direct => RenderMode::Direct,
            _ => RenderMode::GpuDriven,
        });
        self.app.occlusion_culling = matches!(mode, Occlusion | ClustersHiZ);
        self.app.meshlets = matches!(mode, Clusters | ClustersHiZ);
        let mut encoder = self.device.create_command_encoder(&Default::default());
        self.renderer.render(
            Frame {
                device: &self.device,
                queue: &self.queue,
                encoder: &mut encoder,
                target: &self.target,
                format: FORMAT,
                size: SIDE,
            },
            &mut self.app,
        )?;
        if self.renderer.gpu_driven() != driven {
            return Err("architecture requires GPU culling with indexed indirect draws".into());
        }
        let graph = self.renderer.frame_graph();
        assert_eq!(
            graph.path,
            match mode {
                Automatic | Grouped => RenderPath::Grouped,
                Direct => RenderPath::Direct,
                PerBatch => RenderPath::Instanced,
                Occlusion => RenderPath::HiZ,
                Clusters => RenderPath::Meshlets,
                ClustersHiZ => RenderPath::MeshletsHiZ,
            }
        );
        if self.app.meshlets {
            assert!(graph.meshlets > 0);
        }
        if mode != PerBatch {
            assert_eq!(graph.instance_allocations, 0);
        }
        Ok(encoder)
    }

    // Read counters and pixels outside the timed camera traversal.
    fn capture(&mut self, camera: PerspectiveCamera, mode: Mode) -> Result<(Vec<u32>, Vec<u8>)> {
        let driven = mode != Direct;
        let mut encoder = self.encode(camera, mode)?;
        let offset = if driven {
            self.renderer.stats().batches * 8
        } else {
            0
        };
        let readback = self.device.create_buffer(&gpu::BufferDescriptor {
            label: Some("Sponza counters and RGBA"),
            size: offset as u64 + u64::from(SIDE.0 * SIDE.1 * 4),
            usage: gpu::BufferUsages::MAP_READ | gpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        if self.app.meshlets {
            assert!(self.renderer.copy_meshlet_counts(&mut encoder, &readback));
        } else if driven {
            assert!(self.renderer.copy_draw_counts(&mut encoder, &readback));
        }
        encoder.copy_texture_to_buffer(
            self.output.as_image_copy(),
            gpu::TexelCopyBufferInfo {
                buffer: &readback,
                layout: gpu::TexelCopyBufferLayout {
                    offset: offset as u64,
                    bytes_per_row: Some(SIDE.0 * 4),
                    rows_per_image: None,
                },
            },
            self.output.size(),
        );
        self.queue.submit([encoder.finish()]);
        let slice = readback.slice(..);
        let (tx, rx) = mpsc::channel();
        slice.map_async(gpu::MapMode::Read, move |r| tx.send(r).unwrap());
        self.device.poll(gpu::PollType::wait_indefinitely())?;
        rx.recv()??;
        let bytes = slice.get_mapped_range()?;
        if self.app.meshlets {
            let counts = bytes[..offset / 2]
                .as_chunks::<4>()
                .0
                .iter()
                .map(|p| {
                    let indices = u32::from_le_bytes(*p);
                    assert!(indices.is_multiple_of(3));
                    indices / 3
                })
                .collect();
            return Ok((counts, bytes[offset..].to_vec()));
        }
        let counts = bytes[..offset]
            .as_chunks::<8>()
            .0
            .iter()
            .map(|pair| {
                let [high, low] = pair.as_chunks::<4>().0 else {
                    unreachable!()
                };
                assert_eq!(u32::from_le_bytes(*low), 0);
                let n = u32::from_le_bytes(*high);
                assert!(n <= 1);
                n
            })
            .collect();
        Ok((counts, bytes[offset..].to_vec()))
    }

    fn pipeline(&mut self, cameras: &[PerspectiveCamera], triangles: &[u32]) -> Result<()> {
        let mut references = Vec::new();
        for &camera in cameras {
            let (_, pixels) = self.capture(camera, Direct)?;
            references.push(pixels);
        }
        let mut views = vec![];
        for (i, &camera) in cameras.iter().enumerate() {
            let (plain, pixels) = self.capture(camera, Clusters)?;
            let (culled, hiz) = self.capture(camera, ClustersHiZ)?;
            for (path, frame) in [("meshlets", pixels), ("meshlets+Hi-Z", hiz)] {
                let different = frame
                    .as_chunks::<4>()
                    .0
                    .iter()
                    .zip(references[i].as_chunks::<4>().0)
                    .filter(|(p, q)| p != q)
                    .count();
                assert_eq!(different, 0, "view {} {path}", i + 1);
            }
            assert_eq!(plain.len(), triangles.len());
            assert_eq!(culled.len(), triangles.len());
            for ((a, b), limit) in plain.iter().zip(&culled).zip(triangles) {
                assert!(b <= a && a <= limit);
            }
            views.push(
                json!({"view":i+1, "frustum_triangles":plain.iter().sum::<u32>(),
                 "hiz_triangles":culled.iter().sum::<u32>(),"different_pixels":0}),
            );
        }
        self.renderer.set_visibility_cache(true);
        let (original, pixels) = self.capture(cameras[0], ClustersHiZ)?;
        let graph = self.renderer.frame_graph();
        assert_eq!(graph.meshlet_dispatches, 3);
        let (counts, cached) = self.capture(cameras[0], ClustersHiZ)?;
        assert!(original == counts && pixels == cached);
        assert_eq!(
            self.renderer.frame_graph().stages(),
            [tide3d::driven::Stage::Color]
        );
        let report = json!({
            "scene":"Intel Sponza Base Scene 003, geometry only",
            "adapter":self.device.adapter_info().name,"resolution":SIDE,"msaa":4,
            "triangles":triangles.iter().sum::<u32>(),"meshlets":graph.meshlets,"parents":graph.meshlet_parents,
            "color_draws":self.renderer.stats().draw_calls,"depth_draws":graph.depth_draws,
            "depth_triangles":graph.depth_triangles,"pyramid_dispatches":graph.pyramid_dispatches,
            "selection_dispatches":graph.meshlet_dispatches,"cache_hit":true,"views":views
        });
        fs::write(
            "target/architecture/pipeline.json",
            serde_json::to_vec_pretty(&report)?,
        )?;
        println!("{report}");
        Ok(())
    }

    fn measure(&mut self) -> Result<Value> {
        let mut times: [Vec<f64>; 4] = Default::default();
        let mut uploads = 0;
        for i in 0..WARMUP + FRAMES {
            let t = i.saturating_sub(WARMUP) as f32 / (FRAMES - 1) as f32;
            let camera = traversal(t);
            // Balanced Latin square. Each path occupies every position and
            // follows every other path equally often across the timed frames.
            let orders = [[0, 1, 3, 2], [1, 2, 0, 3], [2, 3, 1, 0], [3, 0, 2, 1]];
            for mode in orders[i % 4] {
                let start = Instant::now();
                let encoder = self.encode(camera, [Direct, PerBatch, Grouped, Occlusion][mode])?;
                self.queue.submit([encoder.finish()]);
                self.device.poll(gpu::PollType::wait_indefinitely())?;
                let ms = start.elapsed().as_secs_f64() * 1000.;
                uploads += self.renderer.uploaded_bytes();
                assert_eq!(self.renderer.grouped_upload_bytes(), 0);
                if mode > 0 {
                    assert_eq!(
                        self.renderer.classified_batches(),
                        self.renderer.stats().batches
                    );
                }
                if i >= WARMUP {
                    times[mode].push(ms);
                }
            }
        }
        assert_eq!(uploads, 0);
        let [direct, gpu, grouped, hiz] = times.map(|mut v| {
            let samples = v.clone();
            v.sort_unstable_by(f64::total_cmp);
            let p = |q: usize| v[(q * v.len()).div_ceil(100) - 1];
            json!({"p50":p(50),"p95":p(95),"samples":samples})
        });
        Ok(
            json!({"warmup":WARMUP,"frames":FRAMES,"instance_bytes":uploads,
            "grouped_table_bytes":0,"serialized_frame_ms":{"direct":direct,"per_batch":gpu,"grouped":grouped,"occlusion":hiz}}),
        )
    }
}

// Move continuously down the central aisle. Both paths see identical views.
fn traversal(t: f32) -> PerspectiveCamera {
    PerspectiveCamera::new(62., 0.1, 100.)
        .at(-9. + 17. * t, 1.65, -0.8 + 1.6 * t)
        .looking_at(12., 4.4, 0.)
}

fn source_camera(node: &Value) -> Result<PerspectiveCamera> {
    let eye = Vec3::from_array(serde_json::from_value(node["translation"].clone())?);
    let rotation = Quat::from_array(serde_json::from_value(node["rotation"].clone())?).normalize();
    Ok(PerspectiveCamera {
        eye,
        target: eye - rotation * Vec3::Z,
        fov_y: serde_json::from_value(node["yfov"].clone())?,
        near: serde_json::from_value(node["znear"].clone())?,
        far: serde_json::from_value(node["zfar"].clone())?,
    })
}

fn save(file: &Path, pixels: &[u8]) -> Result<()> {
    let mut png = png::Encoder::new(
        std::io::BufWriter::new(fs::File::create(file)?),
        SIDE.0,
        SIDE.1,
    );
    png.set_color(png::ColorType::Rgba);
    png.set_depth(png::BitDepth::Eight);
    let mut writer = png.write_header()?;
    writer.write_image_data(pixels)?;
    writer.finish()?;
    Ok(())
}

fn main() -> Result<()> {
    let dir = Path::new("target/architecture");
    let scene = fs::read(dir.join("scene.glb"))
        .map_err(|e| format!("{e}. Prepare Intel Sponza with python3 tools/architecture.py"))?;
    let meta: Value = serde_json::from_slice(&fs::read(dir.join("scene.json"))?)?;
    let triangles: Vec<u32> = serde_json::from_value(meta["triangles"].clone())?;
    let mut app = App::new();
    app.background = 0x91c2e9;
    app.lod_pixels = 0.;
    app.add_light(AmbientLight::new(0xd4e2ff, 0.40))?;
    app.add_light(SunLight::new(0xffe1ba, 3.5).from(-0.34, 0.87, 0.62))?;
    app.add_light(PointLight::new(0xffd096, 30.).at(0., 5.2, 0.).range(13.))?;
    app.load_bytes("Intel Sponza 003", &scene)?;
    let bytes = scene.len();
    drop(scene);
    assert_eq!(app.model_stats().primitives, triangles.len());
    let adapter =
        pollster::block_on(gpu::Instance::default().request_adapter(&Default::default()))?;
    let info = adapter.get_info();
    let (device, queue) = pollster::block_on(adapter.request_device(&Default::default()))?;
    let output = device.create_texture(&gpu::TextureDescriptor {
        label: Some("Sponza offscreen"),
        size: gpu::Extent3d {
            width: SIDE.0,
            height: SIDE.1,
            depth_or_array_layers: 1,
        },
        mip_level_count: 1,
        sample_count: 1,
        dimension: gpu::TextureDimension::D2,
        format: FORMAT,
        usage: gpu::TextureUsages::RENDER_ATTACHMENT | gpu::TextureUsages::COPY_SRC,
        view_formats: &[],
    });
    let target = output.create_view(&Default::default());
    let mut renderer = SceneRenderer::new(&device);
    renderer.set_visibility_cache(false);
    let mut bench = Bench {
        device,
        queue,
        output,
        target,
        renderer,
        app,
    };
    let mut views = Vec::new();
    let mut initial_bytes = 0;
    let mut mismatches = 0;
    let mut cameras = meta["cameras"]
        .as_array()
        .ok_or("missing camera metadata")?
        .iter()
        .map(source_camera)
        .collect::<Result<Vec<_>>>()?;
    assert_eq!(cameras.len(), 6);
    cameras.extend([traversal(0.), traversal(0.5), traversal(1.)]);
    if std::env::args().nth(1).as_deref() == Some("--pipeline") {
        return bench.pipeline(&cameras, &triangles);
    }
    let mut graph = tide3d::driven::FrameGraph::default();
    let mut saved_triangles = 0;
    let mut dispatches = Value::Null;
    let mut first_allocations = Value::Null;
    for (i, camera) in cameras.into_iter().enumerate() {
        let (_, direct) = bench.capture(camera, Direct)?;
        initial_bytes += bench.renderer.uploaded_bytes();
        let direct_graph = bench.renderer.frame_graph();
        let (auto_counts, auto_pixels) = bench.capture(camera, Automatic)?;
        let auto = bench.renderer.frame_graph();
        assert_eq!(auto.grouped_dispatches, 1);
        assert_eq!(auto.instance_dispatches, 0);
        assert_eq!(
            bench.renderer.grouped_upload_bytes(),
            if i == 0 { triangles.len() * 96 } else { 0 }
        );
        let (counts, gpu) = bench.capture(camera, PerBatch)?;
        let per_batch = bench.renderer.frame_graph();
        assert_eq!(per_batch.instance_dispatches as usize, triangles.len());
        assert_eq!(per_batch.grouped_dispatches, 0);
        assert_eq!(
            per_batch.instance_allocations,
            if i == 0 { triangles.len() } else { 0 }
        );
        if i == 0 {
            first_allocations = json!({
                "direct": direct_graph.instance_allocations,
                "auto": auto.instance_allocations,
                "per_batch": per_batch.instance_allocations,
            });
        }
        let (group_counts, group_pixels) = bench.capture(camera, Grouped)?;
        let grouped = bench.renderer.frame_graph();
        assert_eq!(auto, grouped);
        assert_eq!(bench.renderer.grouped_upload_bytes(), 0);
        assert!(
            auto_counts == counts && auto_pixels == gpu,
            "automatic path differs at view {}",
            i + 1
        );
        assert_eq!(
            counts,
            group_counts,
            "culling counters differ at view {}",
            i + 1
        );
        assert!(
            gpu == group_pixels,
            "grouped image differs at view {}",
            i + 1
        );
        let (hiz_counts, hiz_pixels) = bench.capture(camera, Occlusion)?;
        assert!(
            hiz_pixels == direct,
            "occlusion image differs at view {}",
            i + 1
        );
        assert_eq!(hiz_counts.len(), counts.len());
        assert!(hiz_counts.iter().zip(&counts).all(|(a, b)| a <= b));
        graph = bench.renderer.frame_graph();
        assert!(graph.depth_draws > 0 && graph.pyramid_dispatches > 0);
        let actual = json!({
            "direct": direct_graph.visibility_dispatches(),
            "auto": auto.visibility_dispatches(),
            "per_batch": per_batch.visibility_dispatches(),
            "grouped": grouped.visibility_dispatches(),
            "occlusion": graph.pyramid_dispatches + graph.visibility_dispatches(),
        });
        if i == 0 {
            dispatches = actual;
        } else {
            assert_eq!(dispatches, actual);
        }
        let hiz_visible = hiz_counts.iter().sum::<u32>();
        let hiz_triangles: u32 = hiz_counts.iter().zip(&triangles).map(|(a, b)| a * b).sum();
        assert_eq!(bench.renderer.uploaded_bytes(), 0);
        assert_eq!(counts.len(), triangles.len());
        let visible = counts.iter().sum::<u32>();
        let submitted: u32 = counts.iter().zip(&triangles).map(|(a, b)| a * b).sum();
        saved_triangles += submitted - hiz_triangles;
        let different = direct
            .as_chunks::<4>()
            .0
            .iter()
            .zip(gpu.as_chunks::<4>().0)
            .filter(|(a, b)| a != b)
            .count();
        mismatches += different;
        let file = format!("view-{:02}.png", i + 1);
        save(&dir.join(&file), &gpu)?;
        assert!(visible > 0 && gpu.as_chunks::<4>().0.iter().any(|p| p != &gpu[..4]));
        views.push(
            json!({"png":file,"eye":camera.eye.to_array(),"target":camera.target.to_array(),
            "vertical_fov_degrees":camera.fov_y.to_degrees(),"visible_primitives":visible,
            "submitted_triangles":submitted,"different_pixels":different,
            "occlusion_visible":hiz_visible,"occlusion_color_triangles":hiz_triangles,
            "occlusion_different_pixels":0}),
        );
    }
    assert!(saved_triangles > 0, "expected a hidden primitive");
    // A repeated view must also work with caching, after switching render paths.
    bench.renderer.set_visibility_cache(true);
    let camera = traversal(0.5);
    let (reference, pixels) = bench.capture(camera, Automatic)?;
    assert_eq!(bench.renderer.classified_batches(), triangles.len());
    assert_eq!(bench.renderer.frame_graph().visibility_dispatches(), 1);
    let (per_batch, independent) = bench.capture(camera, PerBatch)?;
    assert!(per_batch == reference && independent == pixels);
    assert_eq!(
        bench.renderer.frame_graph().visibility_dispatches() as usize,
        triangles.len()
    );
    let (reused, cached) = bench.capture(camera, Grouped)?;
    assert_eq!(bench.renderer.classified_batches(), 0);
    assert_eq!(bench.renderer.frame_graph().visibility_dispatches(), 0);
    assert!(reused == reference && cached == pixels);
    assert_eq!(bench.renderer.grouped_upload_bytes(), 0);
    let (hiz_counts, hiz) = bench.capture(camera, Occlusion)?;
    assert_eq!(bench.renderer.classified_batches(), triangles.len());
    assert_eq!(bench.renderer.frame_graph(), graph);
    let (hiz_cached_counts, hiz_cached) = bench.capture(camera, Occlusion)?;
    assert!(hiz_cached == hiz && hiz == pixels && hiz_cached_counts == hiz_counts);
    assert_eq!(bench.renderer.classified_batches(), 0);
    assert_eq!(
        bench.renderer.frame_graph().stages(),
        [tide3d::driven::Stage::Color]
    );
    let (restored, restored_pixels) = bench.capture(camera, Grouped)?;
    assert!(restored == reference && restored_pixels == pixels);
    assert_eq!(bench.renderer.classified_batches(), triangles.len());
    bench.renderer.set_visibility_cache(false);
    let vertex_bytes = meta["vertices"].as_u64().unwrap() * size_of::<tide3d::Vertex>() as u64;
    let index_bytes = u64::from(triangles.iter().sum::<u32>()) * 3 * size_of::<u32>() as u64;
    let report = json!({
        "scene":"Intel Sponza Base Scene 003, geometry only", "adapter":info.name,
        "backend":format!("{:?}",info.backend),"resolution":SIDE,"msaa":4,
        "glb_bytes":bytes,"vertices":meta["vertices"],"triangles":triangles.iter().sum::<u32>(),
        "primitive_batches":triangles.len(),"color_draw_calls_per_path":bench.renderer.stats().draw_calls,
        "depth_draw_calls":graph.depth_draws, "depth_triangles":graph.depth_triangles,
        "pyramid_dispatches":graph.pyramid_dispatches,"occlusion_images_match":true,
        "skipped_color_triangles_across_views":saved_triangles,
        "initial_instance_bytes":initial_bytes,"initial_grouped_bytes":triangles.len()*96,
        "geometry_buffer_bytes":vertex_bytes+index_bytes,"grouped_images_match":true,
        "auto_path":"Grouped","auto_images_match":true,
        "first_instance_workspace_allocations":first_allocations,
        "dispatches_per_moving_view":dispatches,"views":views,"traversal":bench.measure()?,
    });
    fs::write(dir.join("result.json"), serde_json::to_vec_pretty(&report)?)?;
    println!("{report}");
    assert_eq!(mismatches, 0, "direct and indirect images must match");
    Ok(())
}
