//! Read back GPU-selected terrain at fixed detail, after camera cuts and rebases.
//! cargo run --release --locked --example terrain
#[path = "common/capture.rs"]
mod capture;
use capture::Host;
use serde_json::{Value, json};
use std::sync::mpsc;
use tide3d::{prelude::*, wgpu as gpu};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const SIZE: gpu::Extent3d = gpu::Extent3d {
    width: 768,
    height: 448,
    depth_or_array_layers: 1,
};
const CAP: usize = 12 * 1024;
const HOME: [f64; 3] = [3.625, 13.25, 6.125];

fn height(x: f64, z: f64) -> f32 {
    ((x * 0.56).sin() * (z * 0.32).cos() * 0.8
        + ((x + z) * 0.24).cos() * 1.3
        + ((x - z) * 0.94).sin() * 0.18) as f32
}

fn different(a: &[u8], b: &[u8]) -> usize {
    assert_eq!(a.len(), b.len());
    a.as_chunks::<4>()
        .0
        .iter()
        .zip(b.as_chunks::<4>().0)
        .filter(|(x, y)| x != y)
        .count()
}

struct Replay {
    host: Host,
    renderer: SceneRenderer,
    counters: gpu::Buffer,
    app: App,
    regions: Regions,
    peak: usize,
    frames: usize,
}

impl Replay {
    fn new() -> Result<Self> {
        let host = Host::new()?;
        let renderer = SceneRenderer::new(&host.device);
        let counters = host.device.create_buffer(&gpu::BufferDescriptor {
            label: Some("terrain indirect readback"),
            size: 32,
            usage: gpu::BufferUsages::COPY_DST | gpu::BufferUsages::MAP_READ,
            mapped_at_creation: false,
        });
        let mut app = App::new();
        app.camera = PerspectiveCamera::new(47., 0.1, 200.);
        app.background = 0xacdce6;
        app.lod_pixels = 0.;
        let regions = Regions::new(8., 2, 1)?;
        Ok(Self {
            host,
            renderer,
            counters,
            app,
            regions,
            peak: 0,
            frames: 0,
        })
    }
    fn capture(&mut self) -> Result<Vec<u8>> {
        let pixels = self.host.capture(&mut self.renderer, &mut self.app)?;
        let stats = self.renderer.frame_graph().terrain;
        self.frames += 1;
        self.peak = self.peak.max(stats.uploaded_bytes);
        assert!(stats.uploaded_bytes <= CAP);
        Ok(pixels)
    }

    fn counts(&self) -> Result<[u32; 8]> {
        let mut encoder = self.host.device.create_command_encoder(&Default::default());
        assert!(
            self.renderer
                .copy_terrain_counts(&mut encoder, &self.counters)
        );
        self.host.queue.submit([encoder.finish()]);
        let slice = self.counters.slice(..);
        let (tx, rx) = mpsc::channel();
        slice.map_async(gpu::MapMode::Read, move |result| tx.send(result).unwrap());
        self.host.device.poll(gpu::PollType::wait_indefinitely())?;
        rx.recv()??;
        let words: [u32; 8] = bytemuck::pod_read_unaligned(&slice.get_mapped_range()?);
        self.counters.unmap();
        let [
            indices,
            instances,
            first,
            base,
            origin,
            roots,
            refined,
            leaves,
        ] = words;
        assert_eq!([instances, first, base, origin], [1, 0, 0, 0]);
        assert!(refined <= roots && leaves <= 36 * refined);
        assert_eq!(indices, 216 * (roots - refined) + 96 * leaves);
        Ok(words)
    }

    fn visit(&mut self, eye: [f64; 3]) -> Result<(Value, Vec<u8>)> {
        self.app.gpu_driven = true;
        let delta = self.regions.update(&mut self.app, eye)?;
        let view = self.regions.view();
        let center = view.center();
        self.app.camera.eye = view.local(eye);
        self.app.camera.target = view.local([eye[0] + 1.25, 0.5, eye[2] - 8.125]);
        let terrain = self.app.terrain.as_mut().unwrap();
        terrain.follow(view).lod_pixels = 0.;
        let pages = view.pages().len();
        let cells = view.cells().len();
        let begin = self.frames;
        let mut evicted = 0;
        let mut uploaded = 0;
        let mut coarse_only = 0;
        let mut selected;
        let pixels = loop {
            let image = self.capture()?;
            let stats = self.renderer.frame_graph().terrain;
            uploaded += stats.uploaded_bytes;
            evicted += stats.evicted;
            assert_eq!(stats.resident, stats.cells + stats.refined);
            assert!(stats.cells <= cells && stats.refined <= stats.cells);
            // Verify command generation even when the first fine page still
            // spans two submissions. Incomplete pages must never be selected.
            selected = self.counts()?;
            assert!(selected[5] as usize <= stats.cells);
            assert!(selected[6] as usize <= stats.refined);
            if stats.refined == 0 {
                assert!(selected[0] > 0);
                coarse_only += 1;
            }
            if stats.resident == pages {
                break image;
            }
            assert!(
                stats.uploaded_bytes != 0 && self.frames - begin < 100,
                "incomplete terrain stopped progressing"
            );
        };
        let transfers = self.frames - begin;
        let ready = self.renderer.frame_graph().terrain;
        assert!(ready.indirect);
        assert_eq!(ready.draws, 1);
        assert_eq!(ready.cells, cells);
        assert!(transfers > 1);
        if delta.retained == 0 {
            assert!(coarse_only > 0);
        }
        assert!(selected[5] > 0 && selected[6] > 0 && selected[7] > 0);
        self.app.gpu_driven = false;
        let direct = self.capture()?;
        let portable = self.renderer.frame_graph().terrain;
        assert!(!portable.indirect);
        assert_eq!(portable.uploaded_bytes, 0);
        assert_eq!(portable.draws, cells);
        let mismatch = different(&pixels, &direct);
        assert_eq!(mismatch, 0, "direct vs GPU at {center:?}");
        self.app.gpu_driven = true;
        Ok((
            json!({
                "center":[center.x,center.z],"reused_regions":delta.reused,
                "transfer_frames":transfers,"uploaded_bytes":uploaded,"evicted":evicted,
                "coarse_only_frames":coarse_only,
                "resident_pages":pages,"pool_bytes":ready.pool_bytes,"direct_draws":portable.draws,
                "indirect_draws":ready.draws,"different_pixels":mismatch,"visible_cells":selected[5],
                "fine_cells":selected[6],"fine_meshlets":selected[7],"triangles":selected[0]/3
            }),
            pixels,
        ))
    }

    fn levels(&mut self, reference: &[u8]) -> Result<Value> {
        let mut rows = Vec::new();
        let mut previous = u32::MAX;
        let mut saw_mixed_lod = false;
        for px in [0., 150., 225., 300., 450., 700., 100_000.] {
            self.app.terrain.as_mut().unwrap().lod_pixels = px;
            let image = self.capture()?;
            let stats = self.renderer.frame_graph().terrain;
            assert_eq!(stats.uploaded_bytes, 0);
            let counts = self.counts()?;
            let diff = different(reference, &image);
            assert!(counts[6] <= previous);
            saw_mixed_lod |= px > 0. && counts[6] > 0 && counts[6] < previous;
            previous = counts[6];
            if px == 0. {
                assert_eq!(diff, 0);
            }
            if px == 100_000. {
                assert!(diff > 1000 && counts[6] == 0);
            }
            rows.push(
                json!({"lod_pixels":px,"visible_cells":counts[5],"fine_cells":counts[6],
                "fine_meshlets":counts[7],"triangles":counts[0]/3,"changed_pixels":diff}),
            );
        }
        assert!(saw_mixed_lod);
        Ok(Value::Array(rows))
    }
}

fn main() -> Result<()> {
    let mut run = Replay::new()?;
    let blank = run.capture()?;
    let mut terrain = Terrain::new(8., height)?;
    terrain.upload_bytes = CAP;
    run.app.terrain = Some(terrain);

    let (first, reference) = run.visit(HOME)?;
    let covered = different(&blank, &reference);
    assert!(covered > 10_000);
    let levels = run.levels(&reference)?;
    let (negative, _) = run.visit([HOME[0] - 8., HOME[1], HOME[2]])?;
    let (distant, _) = run.visit([-1_000_000_000.375, 13.25, 1_000_000_006.125])?;
    let (last, back) = run.visit(HOME)?;
    assert_eq!(different(&reference, &back), 0);
    assert_eq!(negative["reused_regions"], 5);
    assert!(negative["evicted"].as_u64().unwrap() > 0);
    assert_eq!(distant["evicted"], first["resident_pages"]);

    run.app.shadows = true;
    let shadow = run.capture()?;
    assert!(different(&reference, &shadow) > 0);
    run.app.gpu_driven = false;
    let shadow_direct = run.capture()?;
    assert_eq!(different(&shadow, &shadow_direct), 0);
    run.app.shadows = false;
    run.app.gpu_driven = true;
    run.app.camera.target = run.app.camera.eye + Vec3::new(0.01, 1., 0.02);
    let sky = run.capture()?;
    let words = run.counts()?;
    assert_eq!([words[0], words[5], words[6], words[7]], [0; 4]);
    assert_eq!(different(&blank, &sky), 0);
    run.app.terrain = None;
    let empty = run.capture()?;
    assert_eq!(different(&blank, &empty), 0);
    assert_eq!(run.renderer.frame_graph().terrain.resident, 0);

    let info = run.host.device.adapter_info();
    let report = json!({
        "adapter":info.name,"backend":format!("{:?}",info.backend),"size":[SIZE.width,SIZE.height],
        "budget_bytes":CAP,"peak_uploaded_bytes":run.peak,"frames":run.frames,
        "views":[first,negative,distant,last],"lod":levels,"terrain_pixels":covered,
        "return_different_pixels":0,"shadow_direct_different_pixels":0,
        "shadow_changed_pixels":different(&reference,&shadow),"sky_indices":words[0],
        "removed_resident":run.renderer.frame_graph().terrain.resident
    });
    println!("{}", serde_json::to_string_pretty(&report)?);
    Ok(())
}
