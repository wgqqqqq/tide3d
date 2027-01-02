//! Local IPC for the Agent CLI. Only execute trusted, packaged sources.
#[cfg(all(
    feature = "diagnostic-timestamps",
    not(any(target_arch = "wasm32", target_os = "ios", target_os = "android"))
))]
#[path = "support/timestamps.rs"]
mod timestamps;

#[cfg(all(
    feature = "frame-tape",
    not(any(target_arch = "wasm32", target_os = "ios", target_os = "android"))
))]
#[path = "support/frame_tape.rs"]
mod frame_tape;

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
    use tide3d_js::{NativeScene, OffscreenFrames, agent};
    use tide3d_three::capture::{FORMAT, HEIGHT, SIZE, WIDTH, readback};
    let dir = PathBuf::from(env::args_os().nth(1).ok_or("expected run directory")?);
    let request: Value = serde_json::from_slice(&fs::read(dir.join("request.json"))?)?;
    let source = format!(
        "globalThis.__tideConfig={request};globalThis.innerWidth={WIDTH};globalThis.innerHeight={HEIGHT};\n{}",
        fs::read_to_string(dir.join("bundle.js"))?
    );
    let start = Instant::now();
    let ms = |t: Instant| t.elapsed().as_secs_f64() * 1000.;
    let asset_pack = request["assetDir"]
        .as_str()
        .map(PathBuf::from)
        .or_else(|| {
            dir.join("asset-manifest.json")
                .is_file()
                .then(|| dir.clone())
        })
        .map(tide3d::asset_pack::AssetPackReader::open_dir)
        .transpose()?
        .map(std::sync::Arc::new);
    let result = if request["headless"] == true {
        let storage = (request["checkSave"] == true).then(|| dir.join("saves"));
        agent::simulate_with_host(&source, storage, asset_pack)?
    } else {
        // Only the CI replay build opts into Microsoft's versioned WARP
        // package. The ordinary player and its driver search are unchanged.
        #[cfg(windows)]
        let _warp = if let Some(path) = option_env!("TIDE_CI_WARP_PATH") {
            let file = std::path::Path::new(path);
            assert!(file.is_absolute() && file.ends_with("d3d10warp.dll"));
            // SAFETY: the trusted build pins the official package digest
            // and machine architecture. Keep it loaded past device teardown.
            Some(unsafe { libloading::Library::new(file)? })
        } else {
            None
        };
        let instance = tide3d_js::desktop_instance();
        let adapter = pollster::block_on(instance.request_adapter(&Default::default()))?;
        let gpu_enabled = cfg!(feature = "diagnostic-timestamps")
            && request["colorTimestamps"] == true
            && adapter.features().contains(gpu::Features::TIMESTAMP_QUERY);
        let mut required_features = tide3d::driven::optional_features(&adapter);
        if gpu_enabled {
            required_features |= gpu::Features::TIMESTAMP_QUERY;
        }
        let (device, queue) = pollster::block_on(adapter.request_device(&gpu::DeviceDescriptor {
            required_features,
            ..Default::default()
        }))?;
        let progress = env::var_os("TIDE_GPU_PROGRESS").is_some();
        let lost = std::sync::Arc::new(std::sync::OnceLock::new());
        if progress {
            eprintln!("Graphics adapter: {:?}", device.adapter_info());
            let fault = lost.clone();
            device.set_device_lost_callback(move |reason, message| {
                let _ = fault.set(format!("Graphics device lost ({reason:?}): {message}"));
            });
        }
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
        let mut scene = NativeScene::new_with_host(
            &device,
            &queue,
            &source,
            (WIDTH, HEIGHT),
            None,
            asset_pack,
            request["bridgeProfile"] == true,
        )?;
        let mut bridge = Vec::new();
        let count = request["frames"]
            .as_u64()
            .ok_or("missing frame count")?
            .max(1);
        let replay = request["frameTape"] == true;
        #[cfg(not(feature = "frame-tape"))]
        if replay {
            return Err("Missing frame-tape feature".into());
        }
        #[cfg(feature = "frame-tape")]
        let mut player = if replay {
            Some(frame_tape::capture(
                &mut scene, &device, &queue, &view, count,
            )?)
        } else {
            None
        };
        let mut cpu = Vec::new();
        let mut completion = Vec::new();
        let mut first = None;
        let mut last = None;
        let paced = request["paced"] == true;
        let tracing = paced || request["trace"] == true;
        let timing = tracing || request["frameCosts"] == true || request["bridgeProfile"] == true;
        // In throughput mode wait only for a free slot. No latency samples
        // are emitted: a later fence check is not the completion timestamp.
        let depth = match request.get("maxInFlight") {
            None => 0,
            Some(n) => match n.as_u64() {
                Some(n @ 1..=3)
                    if !tracing
                        && request["colorTimestamps"] != true
                        && request["bridgeProfile"] != true =>
                {
                    n as usize
                }
                _ => return Err("expected 1..=3 in-flight frames without tracing or pacing".into()),
            },
        };
        let mut pending = OffscreenFrames::new(depth);
        let mut peak = 0;
        let mut throttle_ms = 0.;
        let mut checks = 0usize;
        let track_uploads = tracing && request["renderPhases"] == true;
        let mut uploads = Vec::new();
        #[cfg(feature = "diagnostic-timestamps")]
        let mut queries = if gpu_enabled {
            Some(timestamps::Timestamps::new(&device, u32::try_from(count)?))
        } else {
            None
        };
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
            if progress {
                eprintln!("Drawing frame {} of {count}", index + 1);
            }
            if paced && index > 0 {
                thread::sleep(deadline.saturating_duration_since(Instant::now()));
            }
            if depth != 0 {
                let throttle = Instant::now();
                if pending.begin(&device)? {
                    checks += 1;
                    throttle_ms += ms(throttle);
                }
            }
            let before = Instant::now();
            if tracing || depth != 0 {
                starts.push(before.duration_since(origin).as_secs_f64() * 1000.);
            }
            if paced {
                // Preserve the original phase across small timer overshoots.
                // Rebase after a late frame, never burst to catch up lost slots.
                if before.saturating_duration_since(deadline) > period / 2 {
                    deadline = before;
                }
                deadline += period;
            }
            let mut encoder = device.create_command_encoder(&Default::default());
            let mut draw = || {
                let frame = Frame {
                    device: &device,
                    queue: &queue,
                    encoder: &mut encoder,
                    target: &view,
                    format: FORMAT,
                    size: (WIDTH, HEIGHT),
                };
                #[cfg(feature = "frame-tape")]
                if let Some(player) = &mut player {
                    let counts = player.draw(frame)?;
                    return Ok(tide3d_js::Stats {
                        path: "Replay".into(),
                        draws: counts.draws,
                        instances: counts.instances,
                        ..Default::default()
                    });
                }
                scene.draw(frame, index as f64 * 1000. / 60.)
            };
            #[cfg(feature = "diagnostic-timestamps")]
            let stats = match queries.as_mut() {
                Some(q) => q.draw(index as u32, &view, draw),
                None => draw(),
            }?;
            #[cfg(not(feature = "diagnostic-timestamps"))]
            let stats = draw()?;
            let commands = encoder.finish();
            let submission = timing.then(Instant::now);
            let fence = queue.submit([commands]);
            let submitted = Instant::now();
            cpu.push(submitted.duration_since(before).as_secs_f64() * 1000.);
            if depth == 0 {
                device.poll(gpu::PollType::wait_indefinitely())?;
                if progress && let Some(error) = lost.get() {
                    return Err(error.clone().into());
                }
                completion.push(ms(before));
            } else {
                pending.submitted(fence);
                peak = peak.max(pending.tracked());
            }
            if let Some(indices) = request["sampleFrames"].as_array()
                && indices.contains(&json!(index + 1))
            {
                pending.drain(&device)?;
                fs::write(
                    dir.join(format!("frame-{}.rgba", index + 1)),
                    readback(&device, &queue, &target, &|| {})?,
                )?;
            }
            if replay {
                draws.push(stats.draws);
                if let Some(t) = submission {
                    submit.push(submitted.duration_since(t).as_secs_f64() * 1000.);
                }
                if index == 0 {
                    first = Some(stats);
                } else {
                    last = Some(stats);
                }
                continue;
            }
            if let Some(sample) = scene.take_bridge_profile() {
                bridge.push(sample);
            }
            let (step, graph) = scene.draw_profile();
            // A final shader pass uses another renderer. The primary graph
            // can still report a previous frame in that case.
            if stats.path == "Direct" {
                recordings += usize::from(graph.bundle_recorded_draws != 0);
                hits += usize::from(graph.bundle_replayed_draws != 0);
                recorded += graph.bundle_recorded_draws;
                replayed += graph.bundle_replayed_draws;
            }
            if track_uploads {
                uploads.push((stats.path == "Direct").then(|| tide3d_three::frame_uploads(&graph)));
            }
            if let Some(t) = submission {
                submit.push(submitted.duration_since(t).as_secs_f64() * 1000.);
                callback.push(step);
            }
            if tracing || depth != 0 {
                draws.push(stats.draws);
            }
            if tracing {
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
        let drain = Instant::now();
        pending.drain(&device)?;
        let drain_ms = ms(drain);
        let elapsed_ms = ms(origin);
        let mut report = agent::finish(&scene)?;
        let first = first.ok_or("no render")?;
        let profile = &mut report["profile"];
        #[cfg(feature = "frame-tape")]
        if let Some(player) = player {
            profile["replayTotals"] = json!(player.totals());
        } else if request["details"] == true {
            profile["passStats"] = json!(scene.pass_stats());
        }
        profile["adapter"] = json!(device.adapter_info().name);
        profile["driver"] = json!(device.adapter_info().driver);
        profile["backend"] = json!(format!("{:?}", device.adapter_info().backend));
        profile["deviceSetupMs"] = json!(device_ms);
        profile["renderBundles"] = json!({
            "recordings":recordings, "hits":hits,
            "recordedDraws":recorded,"replayedDraws":replayed,
        });
        profile["cpuMs"] = json!(cpu);
        if depth != 0 {
            profile["pipeline"] = json!({
                "maxInFlight":depth, "peakTracked":peak, "checks":checks,
                "throttleMs":throttle_ms, "drainMs":drain_ms, "elapsedMs":elapsed_ms
            });
        } else {
            profile["queueMs"] = json!(completion);
        }
        if !bridge.is_empty() {
            profile["bridge"] = Value::Array(bridge);
        }
        if tracing || depth != 0 || replay {
            profile["starts"] = json!(starts);
            profile["draws"] = json!(draws);
        }
        if track_uploads {
            profile["frameUploads"] = json!(uploads);
        }
        #[cfg(feature = "diagnostic-timestamps")]
        if let Some(q) = queries {
            let mut times = vec![None; count as usize];
            q.read(&device, &queue, &mut times)?;
            profile["colorPassMs"] = json!(times);
        }
        if timing {
            profile["submitMs"] = json!(submit);
            if !replay {
                profile["callbackMs"] = json!(callback);
            }
        }
        if tracing {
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
