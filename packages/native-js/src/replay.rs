//! Fixed-step replay for the desktop runner and the native mobile apps.
use crate::NativeScene;
use serde_json::json;
use std::{fs, path::Path, time::Instant};
use tide3d::{Frame, wgpu as gpu};

use tide3d_three::capture::{FORMAT, FRAMES, SIZE, WARMUP, percentiles, readback};
pub use tide3d_three::capture::{HEIGHT, WIDTH};
type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

/// Replay a trusted local bundle. `stage` is a no-op except on Android GFXStream.
/// The last file published is the JSON report, after both RGBA8 captures.
pub fn run(
    device: &gpu::Device,
    queue: &gpu::Queue,
    source: &str,
    out: &Path,
    name: &str,
    stage: impl Fn(),
) -> Result<()> {
    if name.is_empty()
        || !name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    {
        return Err("Invalid JS replay name".into());
    }
    fs::create_dir_all(out)?;
    let target = device.create_texture(&gpu::TextureDescriptor {
        label: Some("JS replay"),
        size: SIZE,
        mip_level_count: 1,
        sample_count: 1,
        dimension: gpu::TextureDimension::D2,
        format: FORMAT,
        usage: gpu::TextureUsages::RENDER_ATTACHMENT | gpu::TextureUsages::COPY_SRC,
        view_formats: &[],
    });
    let view = target.create_view(&Default::default());
    let setup = Instant::now();
    let mut scene = NativeScene::new(device, queue, source, WIDTH, HEIGHT)?;
    let setup_ms = setup.elapsed().as_secs_f64() * 1000.;
    let mut cpu = Vec::with_capacity(FRAMES - WARMUP);
    let mut completion = Vec::with_capacity(FRAMES - WARMUP);
    // Keep first-use work visible even though the timing percentiles
    // exclude warmup. Read JS counters after the queue fence.
    let mut trace = Vec::with_capacity(FRAMES);
    scene.context.with(|ctx| {
        ctx.eval::<(), _>(
            "globalThis.__tideHost.measureTimings = true; globalThis.__tideHost.frameStats = [];",
        )
    })?;
    let mut last = None;
    for tick in 0..FRAMES {
        let start = Instant::now();
        let mut encoder = device.create_command_encoder(&Default::default());
        // As in the live host, stage the optional offscreen submit as
        // well as the canvas submit. The emulator replaces any unused wait.
        stage();
        last = Some(scene.draw(
            Frame {
                device,
                queue,
                encoder: &mut encoder,
                target: &view,
                format: FORMAT,
                size: (WIDTH, HEIGHT),
            },
            tick as f64 * 1000. / 30.,
        )?);
        stage();
        queue.submit([encoder.finish()]);
        let elapsed = start.elapsed().as_secs_f64() * 1000.;
        if tick >= WARMUP {
            cpu.push(elapsed);
        }
        // Drain work outside the CPU measurement. Keep readback out of
        // timed command buffers even on the two capture frames.
        device.poll(gpu::PollType::wait_indefinitely())?;
        if tick >= WARMUP {
            // Serialized frame latency, not a GPU timestamp or a presentation interval.
            completion.push(start.elapsed().as_secs_f64() * 1000.);
        }
        let encoded: String = scene
            .context
            .with(|ctx| ctx.eval("JSON.stringify(globalThis.__tideHost.frameStats.splice(0))"))?;
        let passes: serde_json::Value = serde_json::from_str(&encoded)?;
        trace.push(json!({"tick":tick, "stepMs":scene.step_ms, "cpuMs":elapsed, "passes":passes}));
        if tick == WARMUP - 1 || tick == FRAMES - 1 {
            let suffix = if tick == WARMUP - 1 { "-5" } else { "" };
            fs::write(
                out.join(format!("{name}{suffix}.rgba")),
                readback(device, queue, &target, &stage)?,
            )?;
        }
    }
    let geometry: String = scene
        .context
        .with(|ctx| ctx.eval("JSON.stringify(globalThis.__tideHost.geometryStats?.() ?? null)"))?;
    let resources: serde_json::Value = serde_json::from_str(&geometry)?;
    let images: String = scene
        .context
        .with(|ctx| ctx.eval("__native.imageStats()"))?;
    let images: serde_json::Value = serde_json::from_str(&images)?;
    let stats = last.unwrap();
    let info = device.adapter_info();
    let (median, p95) = percentiles(cpu.clone());
    let [host_ms, eval_ms, jobs_ms, collect_ms] = scene.startup_ms;
    let mem = scene.runtime.memory_usage();
    let report = json!({
        "nativeImages":images,
        "startup":{"hostMs":host_ms,"evalMs":eval_ms,"jobsMs":jobs_ms,"collectMs":collect_ms,"sourceBytes":source.len()},
        "quickJsEnd":{"shapes":mem.shape_count,"shapeBytes":mem.shape_size,
            "objects":mem.obj_count,"objectBytes":mem.obj_size,"propertyBytes":mem.prop_size,
            "arrayElements":mem.fast_array_elements,"stringBytes":mem.str_size,"allocatedBytes":mem.malloc_size},
        "name":name,"width":WIDTH,"height":HEIGHT,"frames":FRAMES,"warmup":WARMUP,
        "backend":format!("{:?}",info.backend),"adapter":info.name,
        "trace":trace,"geometry":resources,"quickJsEndBytes":mem.memory_used_size,
        "setupMs":setup_ms,"cpu":cpu,"median":median,"p95":p95,
        "draws":stats.draws,"instances":stats.instances,"path":stats.path,
        "dispatches":stats.dispatches,"instanceBytes":stats.instance_bytes,"uploads":stats.uploads,
        "debug":cfg!(debug_assertions),"completion":completion, "probe":scene.probe()?,
    });
    let tmp = out.join(format!("{name}.tmp"));
    fs::write(&tmp, serde_json::to_vec(&report)?)?;
    fs::rename(tmp, out.join(format!("{name}.json")))?;
    Ok(())
}

#[test]
fn thirty_samples() {
    assert_eq!(
        percentiles((1..=30).rev().map(f64::from).collect()),
        (15.5, 29.)
    );
}
