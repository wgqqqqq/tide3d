//! Local IPC for the Agent CLI. Only execute trusted, packaged sources.
#[cfg(any(target_arch = "wasm32", target_os = "ios", target_os = "android"))]
fn main() {}

#[cfg(not(any(target_arch = "wasm32", target_os = "ios", target_os = "android")))]
fn main() -> Result<(), Box<dyn std::error::Error>> {
    use serde_json::{Value, json};
    use std::{
        env, fs,
        path::PathBuf,
        thread,
        time::{Duration, Instant},
    };
    use tide3d::{Frame, wgpu as gpu};
    use tide3d_js::{NativeScene, agent};
    use tide3d_three::capture::{FORMAT, HEIGHT, SIZE, WIDTH, readback};
    let dir = PathBuf::from(env::args_os().nth(1).ok_or("expected run directory")?);
    let request: Value = serde_json::from_slice(&fs::read(dir.join("request.json"))?)?;
    let source = format!(
        "globalThis.__tideConfig={request};globalThis.innerWidth={WIDTH};globalThis.innerHeight={HEIGHT};\n{}",
        fs::read_to_string(dir.join("bundle.js"))?
    );
    let start = Instant::now();
    let ms = |t: Instant| t.elapsed().as_secs_f64() * 1000.;
    let result = if request["headless"] == true {
        let storage = (request["checkSave"] == true).then(|| dir.join("saves"));
        agent::simulate_with_storage(&source, storage)?
    } else {
        let instance = gpu::Instance::default();
        let adapter = pollster::block_on(instance.request_adapter(&Default::default()))?;
        let (device, queue) = pollster::block_on(adapter.request_device(&gpu::DeviceDescriptor {
            required_features: tide3d::driven::optional_features(&adapter),
            ..Default::default()
        }))?;
        let target = device.create_texture(&gpu::TextureDescriptor {
            label: Some("Agent capture"),
            size: SIZE,
            mip_level_count: 1,
            sample_count: 1,
            dimension: gpu::TextureDimension::D2,
            format: FORMAT,
            usage: gpu::TextureUsages::RENDER_ATTACHMENT | gpu::TextureUsages::COPY_SRC,
            view_formats: &[],
        });
        let view = target.create_view(&Default::default());
        let device_ms = ms(start);
        let mut scene = NativeScene::new(&device, &queue, &source, WIDTH, HEIGHT)?;
        let count = request["frames"]
            .as_u64()
            .ok_or("missing frame count")?
            .max(1);
        let mut cpu = Vec::new();
        let mut completion = Vec::new();
        let mut first = None;
        let mut last = None;
        let paced = request["paced"] == true;
        let mut starts = Vec::new();
        let mut draws = Vec::new();
        let mut submit = Vec::new();
        let mut callback = Vec::new();
        let mut recordings = 0usize;
        let mut hits = 0usize;
        let mut recorded = 0usize;
        let mut replayed = 0usize;
        let mut pipeline_creations = Vec::new();
        let mut pipeline_counts = Vec::new();
        let period = Duration::from_secs_f64(1. / 60.);
        let origin = Instant::now();
        let mut deadline = origin;
        for index in 0..count {
            if paced && index > 0 {
                thread::sleep(deadline.saturating_duration_since(Instant::now()));
            }
            let before = Instant::now();
            if paced {
                starts.push(before.duration_since(origin).as_secs_f64() * 1000.);
                // Preserve the original phase across small timer overshoots.
                // Rebase after a late frame, never burst to catch up lost slots.
                if before.saturating_duration_since(deadline) > period / 2 {
                    deadline = before;
                }
                deadline += period;
            }
            let mut encoder = device.create_command_encoder(&Default::default());
            let stats = scene.draw(
                Frame {
                    device: &device,
                    queue: &queue,
                    encoder: &mut encoder,
                    target: &view,
                    format: FORMAT,
                    size: (WIDTH, HEIGHT),
                },
                index as f64 * 1000. / 60.,
            )?;
            let commands = encoder.finish();
            let submission = paced.then(Instant::now);
            queue.submit([commands]);
            let submitted = Instant::now();
            cpu.push(submitted.duration_since(before).as_secs_f64() * 1000.);
            device.poll(gpu::PollType::wait_indefinitely())?;
            completion.push(ms(before));
            let (step, graph) = scene.draw_profile();
            // A final shader pass uses another renderer. The primary graph
            // can still report a previous frame in that case.
            if stats.path == "Direct" {
                recordings += usize::from(graph.bundle_recorded_draws != 0);
                hits += usize::from(graph.bundle_replayed_draws != 0);
                recorded += graph.bundle_recorded_draws;
                replayed += graph.bundle_replayed_draws;
            }
            if let Some(t) = submission {
                submit.push(submitted.duration_since(t).as_secs_f64() * 1000.);
                draws.push(stats.draws);
                callback.push(step);
                pipeline_creations.push(graph.raster_pipeline_creations);
                pipeline_counts.push(graph.raster_pipeline_count);
            }
            // Native draw counters become valid only after the JS callback.
            if index == 0 {
                first = Some(stats);
            } else {
                last = Some(stats);
            }
        }
        let mut report = agent::finish(&scene)?;
        let first = first.ok_or("no render")?;
        let profile = &mut report["profile"];
        profile["adapter"] = json!(device.adapter_info().name);
        profile["backend"] = json!(format!("{:?}", device.adapter_info().backend));
        profile["deviceSetupMs"] = json!(device_ms);
        profile["renderBundles"] = json!({
            "recordings":recordings, "hits":hits,
            "recordedDraws":recorded,"replayedDraws":replayed,
        });
        profile["cpuMs"] = json!(cpu);
        profile["queueMs"] = json!(completion);
        if paced {
            profile["starts"] = json!(starts);
            profile["draws"] = json!(draws);
            profile["submitMs"] = json!(submit);
            profile["callbackMs"] = json!(callback);
            // The JS callback runs before the actual Metal draw.
            for (name, values) in [
                ("rasterPipelineCreations", pipeline_creations),
                ("rasterPipelineCount", pipeline_counts),
            ] {
                profile["firstFrame"][name] = json!(values.first());
                profile["lastFrame"][name] = json!(values.last());
                profile[name] = json!(values);
            }
        }
        for (key, stats) in [
            ("firstFrame", &first),
            ("lastFrame", last.as_ref().unwrap_or(&first)),
        ] {
            profile[key]["draws"] = json!(stats.draws);
            profile[key]["instances"] = json!(stats.instances);
            profile[key]["path"] = json!(stats.path);
            profile[key]["visibilityDispatches"] = json!(stats.dispatches);
        }
        if request["capture"] == true {
            fs::write(
                dir.join("frame.rgba"),
                readback(&device, &queue, &target, &|| {})?,
            )?;
        }
        report
    };
    fs::write(dir.join("result.json"), serde_json::to_vec(&result)?)?;
    Ok(())
}
