//! Headless rendering of a trusted JS bundle. One JSON array per stdin line:
//! `[frames, drain interval, target Hz (0 = unpaced), optional in-flight limit]`.
//! Omitting the limit or passing 0 retains unrestricted submission between
//! drains. An interval of 1 always waits for each submitted frame to finish.
//! starts records elapsed time after pacing and the oldest-fence check.
//! throttleMs measures just that check (including its wait), outside submit.
//! Total ms includes the final drain. peakTracked counts unconfirmed fences,
//! not active GPU commands. It stays zero when tracking is disabled.
#[cfg(not(any(target_arch = "wasm32", target_os = "ios", target_os = "android")))]
use std::time::Duration;

#[cfg(any(target_arch = "wasm32", target_os = "ios", target_os = "android"))]
fn main() {}

#[cfg(not(any(target_arch = "wasm32", target_os = "ios", target_os = "android")))]
fn command(line: &str) -> Result<[u32; 4], Box<dyn std::error::Error>> {
    let mut values: Vec<u32> = serde_json::from_str(line)?;
    if values.len() == 3 {
        values.push(0);
    }
    let args: [u32; 4] = values
        .try_into()
        .map_err(|_| "expected [frames, drain, hz, maxInFlight?]")?;
    if args[0] == 0 || args[1] == 0 {
        return Err("expected positive frames and drain".into());
    }
    Ok(args)
}

#[cfg(not(any(target_arch = "wasm32", target_os = "ios", target_os = "android")))]
fn next_deadline(last: Duration, now: Duration, hz: u32, bounded: bool) -> Duration {
    let rate = f64::from(hz);
    if !bounded {
        // Preserve the original nearest-slot schedule for comparison.
        return Duration::from_secs_f64(((now.as_secs_f64() * rate).round() + 1.) / rate);
    }
    // Allow small sleep overshoots to cancel out. After a late frame, rebase
    // on its actual start rather than issuing a burst of missed ticks.
    let period = Duration::from_secs_f64(1. / rate);
    // Sleep coalescing can add several milliseconds. Keep the original
    // phase within half a slot, otherwise reset with a full period ahead.
    if now.saturating_sub(last) <= period / 2 {
        last + period
    } else {
        now + period
    }
}

#[cfg(not(any(target_arch = "wasm32", target_os = "ios", target_os = "android")))]
fn main() -> Result<(), Box<dyn std::error::Error>> {
    use serde_json::json;
    use std::{
        env, fs,
        io::{self, BufRead, Write},
        thread,
        time::Instant,
    };
    use tide3d::{Frame, wgpu as gpu};
    use tide3d_js::{NativeScene, OffscreenFrames};
    use tide3d_three::capture::{FORMAT, SIZE, readback};

    let args: Vec<_> = env::args().skip(1).collect();
    let [bundle, width, height, capture] = args.as_slice() else {
        return Err("usage: offscreen-throughput bundle.js width height still.rgba".into());
    };
    let (width, height) = (width.parse()?, height.parse()?);
    let instance = gpu::Instance::default();
    let adapter = pollster::block_on(instance.request_adapter(&Default::default()))?;
    let (device, queue) = pollster::block_on(adapter.request_device(&gpu::DeviceDescriptor {
        required_features: tide3d::driven::optional_features(&adapter),
        ..Default::default()
    }))?;
    let target = device.create_texture(&gpu::TextureDescriptor {
        label: Some("Headless throughput"),
        size: gpu::Extent3d {
            width,
            height,
            ..SIZE
        },
        mip_level_count: 1,
        sample_count: 1,
        dimension: gpu::TextureDimension::D2,
        format: FORMAT,
        usage: gpu::TextureUsages::RENDER_ATTACHMENT | gpu::TextureUsages::COPY_SRC,
        view_formats: &[],
    });
    let view = target.create_view(&Default::default());
    let mut scene = NativeScene::new(&device, &queue, &fs::read_to_string(bundle)?, width, height)?;
    let info = device.adapter_info();
    println!(
        "{}",
        json!({"adapter":info.name,"backend":format!("{:?}", info.backend),"debug":cfg!(debug_assertions)})
    );
    io::stdout().flush()?;
    // Opt in for lifecycle tests. Never serialize or inspect the JS heap inside
    // the timed loop. Standard throughput and energy runs skip all diagnostics.
    let profile = env::var_os("TIDE_FRAME_DIAGNOSTICS").is_some();
    let mut tick = 0u64;
    for line in io::stdin().lock().lines() {
        let [frames, drain, hz, limit] = command(&line?)?;
        let mut pending = OffscreenFrames::new(limit as usize);
        let mut peak_tracked = 0;
        let mut throttle = Vec::with_capacity(frames as usize);
        let mut begin = Vec::with_capacity(frames as usize);
        let mut submit = Vec::with_capacity(frames as usize);
        let mut groups = Vec::new();
        let mut diagnostics = Vec::with_capacity(if profile { frames as usize } else { 0 });
        let mut draws = 0;
        let start = Instant::now();
        let mut next = Duration::ZERO;
        for i in 0..frames {
            if hz > 0
                && let Some(delay) = next.checked_sub(start.elapsed())
            {
                thread::sleep(delay);
            }
            let check = Instant::now();
            let checked = pending.begin(&device)?;
            let frame_start = Instant::now();
            throttle.push(if checked {
                frame_start.duration_since(check).as_secs_f64() * 1000.
            } else {
                0.
            });
            let t = frame_start.duration_since(start);
            begin.push(t.as_secs_f64() * 1000.);
            if hz > 0 {
                next = next_deadline(next, t, hz, limit > 0);
            }
            let mut encoder = device.create_command_encoder(&Default::default());
            let stats = scene.draw(
                Frame {
                    device: &device,
                    queue: &queue,
                    target: &view,
                    size: (width, height),
                    encoder: &mut encoder,
                    format: FORMAT,
                },
                tick as f64 * 1000. / 60.,
            )?;
            draws += stats.draws;
            tick += 1;
            pending.submitted(queue.submit([encoder.finish()]));
            submit.push(frame_start.elapsed().as_secs_f64() * 1000.);
            peak_tracked = peak_tracked.max(pending.tracked());
            if (i + 1) % drain == 0 || i + 1 == frames {
                device.poll(gpu::PollType::wait_indefinitely())?;
                pending.drained();
                groups.push(start.elapsed().as_secs_f64() * 1000.);
            }
            if profile {
                let (step_ms, graph) = scene.draw_profile();
                diagnostics.push((
                    step_ms,
                    graph,
                    scene.environment_stats(),
                    scene.take_stream_profile(),
                    stats,
                ));
            }
        }
        let ms = start.elapsed().as_secs_f64() * 1000.;
        if tick == u64::from(frames) {
            fs::write(capture, readback(&device, &queue, &target, &|| {})?)?;
        }
        let trace: Vec<_> = diagnostics.into_iter().map(|(step_ms, graph, env, stream, stats)| {
            json!({
                "stepMs": step_ms, "instances": stats.instances, "draws": stats.draws,
                "instanceBytes": stats.instance_bytes, "uploads": stats.uploads,
                "writes": stream.instance_writes, "allocations": stream.instance_allocations,
                "transformRows": stream.transform_instances, "transformBatches": stream.transform_batches,
                "transformSkips": stream.transform_skips, "extractMs": stream.extract_ms,
                "uploadMs": stream.upload_ms,
                "path": stats.path, "newTransmission": graph.transmission_allocated,
                "newCompute": graph.instance_pipeline_creations, "compute": graph.instance_pipeline_count,
                "newPipelines": graph.raster_pipeline_creations, "pipelines": graph.raster_pipeline_count,
                "envWrites": env.uploads, "envBytes": env.upload_bytes, "envFilters": env.prefilters,
                "envHits": env.hits, "envEvictions": env.evictions, "envEntries": env.entries,
                "envResidentBytes": env.resident_bytes,
            })
        }).collect();
        let probe = if profile { Some(scene.probe()?) } else { None };
        println!(
            "{}",
            json!({
                "trace": trace, "probe": probe,
                "ms":ms, "starts":begin, "submit":submit, "groups":groups, "draws":draws,
                "maxInFlight":limit, "peakTracked":peak_tracked, "throttleMs":throttle,
            })
        );
        io::stdout().flush()?;
    }
    Ok(())
}

#[cfg(all(
    test,
    not(any(target_arch = "wasm32", target_os = "ios", target_os = "android"))
))]
mod tests {
    use super::*;

    #[test]
    fn in_flight_limit_is_independent_of_drain_interval() {
        assert_eq!(command("[4,1,0]").unwrap(), [4, 1, 0, 0]);
        assert_eq!(command("[4,1,0,2]").unwrap(), [4, 1, 0, 2]);
        assert_eq!(command("[4,4,60,2]").unwrap(), [4, 4, 60, 2]);
        for invalid in ["[4,1]", "[0,4,60]", "[4,0,60]", "[4,1,0,-1]", "[4,1,0,1,1]"] {
            assert!(command(invalid).is_err());
        }
    }

    #[test]
    fn missed_deadlines_rebase_without_replaying_lost_slots() {
        let ms = Duration::from_millis;
        assert_eq!(next_deadline(ms(20), ms(21), 50, true), ms(40));
        // Repeated 3 ms wake-up delays must not accumulate into 3 s of
        // clock drift after 1,000 scheduled frames.
        let mut planned = ms(20);
        for _ in 0..1000 {
            planned = next_deadline(planned, planned + ms(3), 50, true);
        }
        assert_eq!(planned, ms(20020));
        assert_eq!(next_deadline(ms(20), ms(31), 50, true), ms(51));
        let start = ms(189);
        let next = next_deadline(ms(20), start, 50, true);
        assert!(next >= start + ms(18));
        assert_eq!(next_deadline(next, next, 50, true), next + ms(20));
        assert_eq!(next_deadline(ms(20), start, 50, false), ms(200));
    }
}
