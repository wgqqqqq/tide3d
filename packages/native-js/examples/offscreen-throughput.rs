//! Headless rendering of a trusted JS bundle. One JSON array per stdin line:
//! `[frames, drain interval, target Hz (0 = unpaced), optional in-flight limit]`.
//! Omitting the limit or passing 0 retains unrestricted submission between
//! drains. An interval of 1 always waits for each submitted frame to finish.
//! starts records elapsed time after pacing and the oldest-fence check.
//! throttleMs measures just that check (including its wait), outside submit.
//! Total ms includes the final drain. peakTracked counts unconfirmed fences,
//! not active GPU commands. It stays zero when tracking is disabled.
//!
//! TIDE_FRAME_DIAGNOSTICS enables per-frame CPU traces. Build with
//! `--features diagnostic-timestamps` and set TIDE_GPU_TIMESTAMPS=1 to also
//! time the single indexed color pass on the requested view (null otherwise).
//! encodeMs includes stepMs and encoder.finish. queueSubmitMs times just
//! queue.submit and drainMs times the requested completion waits. paceMs
//! is wall time spent sleeping, lateMs is lateness before checking fences
//! (possibly caused by a slow prior frame). GPU work can overlap CPU work.
#[cfg(not(any(target_arch = "wasm32", target_os = "ios", target_os = "android")))]
use std::time::Duration;

#[cfg(all(
    feature = "diagnostic-timestamps",
    not(any(target_arch = "wasm32", target_os = "ios", target_os = "android"))
))]
#[path = "offscreen-throughput/timestamps.rs"]
mod timestamps;

#[cfg(not(any(target_arch = "wasm32", target_os = "ios", target_os = "android")))]
struct FrameTiming {
    requested_pace: Duration,
    pace: Duration,
    late: Duration,
    throttle_checked: bool,
    encode: Duration,
    submit: Duration,
    drain: Option<Duration>,
    tracked: usize,
}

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
    let gpu_requested = env::var("TIDE_GPU_TIMESTAMPS").as_deref() == Ok("1");
    let profile = gpu_requested || env::var_os("TIDE_FRAME_DIAGNOSTICS").is_some();
    let gpu_enabled = cfg!(feature = "diagnostic-timestamps")
        && gpu_requested
        && adapter.features().contains(gpu::Features::TIMESTAMP_QUERY);
    let mut required_features = tide3d::driven::optional_features(&adapter);
    if gpu_enabled {
        required_features |= gpu::Features::TIMESTAMP_QUERY;
    }
    let (device, queue) = pollster::block_on(adapter.request_device(&gpu::DeviceDescriptor {
        required_features,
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
        json!({
            "adapter":info.name, "backend":format!("{:?}", info.backend), "debug":cfg!(debug_assertions),
            "gpuTimestamps": gpu_enabled, "gpuTimestampScope": gpu_enabled.then_some("primaryIndexedColorPass"),
        })
    );
    io::stdout().flush()?;
    // Opt in for lifecycle tests. Never serialize or inspect the JS heap inside
    // the timed loop. Standard throughput and energy runs skip all diagnostics.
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
        #[cfg(feature = "diagnostic-timestamps")]
        let mut timestamps = gpu_enabled.then(|| timestamps::Timestamps::new(&device, frames));
        let mut draws = 0;
        let start = Instant::now();
        let mut next = Duration::ZERO;
        for i in 0..frames {
            let deadline = next;
            let mut sleep_at = None;
            if hz > 0 {
                let now = start.elapsed();
                if let Some(delay) = deadline.checked_sub(now) {
                    sleep_at = Some(now);
                    thread::sleep(delay);
                }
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
            let mut draw = || {
                scene.draw(
                    Frame {
                        device: &device,
                        queue: &queue,
                        target: &view,
                        size: (width, height),
                        encoder: &mut encoder,
                        format: FORMAT,
                    },
                    tick as f64 * 1000. / 60.,
                )
            };
            #[cfg(feature = "diagnostic-timestamps")]
            let stats = match timestamps.as_mut() {
                Some(queries) => queries.draw(i, &view, draw),
                None => draw(),
            }?;
            #[cfg(not(feature = "diagnostic-timestamps"))]
            let stats = draw()?;
            draws += stats.draws;
            tick += 1;
            let commands = encoder.finish();
            let submitting = profile.then(Instant::now);
            let fence = queue.submit([commands]);
            let submitted = profile.then(Instant::now);
            pending.submitted(fence);
            submit.push(frame_start.elapsed().as_secs_f64() * 1000.);
            let tracked = pending.tracked();
            peak_tracked = peak_tracked.max(tracked);
            let mut drain_time = None;
            if (i + 1) % drain == 0 || i + 1 == frames {
                let draining = profile.then(Instant::now);
                device.poll(gpu::PollType::wait_indefinitely())?;
                drain_time = draining.map(|at| at.elapsed());
                pending.drained();
                groups.push(start.elapsed().as_secs_f64() * 1000.);
            }
            if let (Some(submitting), Some(submitted)) = (submitting, submitted) {
                let (step_ms, graph) = scene.draw_profile();
                let wake = check.duration_since(start);
                diagnostics.push((
                    FrameTiming {
                        requested_pace: sleep_at.map_or(Duration::ZERO, |at| deadline - at),
                        pace: sleep_at.map_or(Duration::ZERO, |at| wake - at),
                        late: if hz > 0 {
                            wake.saturating_sub(deadline)
                        } else {
                            Duration::ZERO
                        },
                        throttle_checked: checked,
                        encode: submitting.duration_since(frame_start),
                        submit: submitted.duration_since(submitting),
                        drain: drain_time,
                        tracked,
                    },
                    step_ms,
                    graph,
                    scene.environment_stats(),
                    scene.take_stream_profile(),
                    stats,
                ));
            }
        }
        let ms = start.elapsed().as_secs_f64() * 1000.;
        #[cfg(feature = "diagnostic-timestamps")]
        let gpu_times = {
            let mut times = vec![None; diagnostics.len()];
            if let Some(queries) = timestamps {
                queries.read(&device, &queue, &mut times)?;
            }
            times
        };
        #[cfg(not(feature = "diagnostic-timestamps"))]
        let gpu_times = std::iter::repeat(None::<f64>);
        if tick == u64::from(frames) {
            fs::write(capture, readback(&device, &queue, &target, &|| {})?)?;
        }
        let to_ms = |t: Duration| t.as_secs_f64() * 1000.;
        let trace: Vec<_> = diagnostics.into_iter().zip(gpu_times).map(|((timing, step_ms, graph, env, stream, stats), gpu_ms)| {
            json!({
                "paceMs": to_ms(timing.pace), "lateMs": to_ms(timing.late),
                "requestedPaceMs": to_ms(timing.requested_pace), "throttleChecked": timing.throttle_checked,
                "encodeMs": to_ms(timing.encode), "queueSubmitMs": to_ms(timing.submit),
                "drainMs": timing.drain.map(to_ms), "tracked": timing.tracked, "gpuMs": gpu_ms,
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
