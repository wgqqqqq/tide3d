//! Bounded headless rendering of a trusted JS bundle. Commands on stdin specify
//! frame count, drain interval and target Hz (0 for unconstrained submission).
#[cfg(any(target_arch = "wasm32", target_os = "ios", target_os = "android"))]
fn main() {}

#[cfg(not(any(target_arch = "wasm32", target_os = "ios", target_os = "android")))]
fn main() -> Result<(), Box<dyn std::error::Error>> {
    use serde_json::json;
    use std::{
        env, fs,
        io::{self, BufRead, Write},
        thread,
        time::{Duration, Instant},
    };
    use tide3d::{Frame, wgpu as gpu};
    use tide3d_js::NativeScene;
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
    let mut tick = 0u64;
    for line in io::stdin().lock().lines() {
        let [frames, drain, hz]: [u32; 3] = serde_json::from_str(&line?)?;
        if frames == 0 || drain == 0 {
            return Err("expected positive frames and drain".into());
        }
        let mut begin = Vec::with_capacity(frames as usize);
        let mut submit = Vec::with_capacity(frames as usize);
        let mut groups = Vec::new();
        let mut draws = 0;
        let start = Instant::now();
        let mut next = 0u64;
        for i in 0..frames {
            if hz > 0 {
                let deadline = Duration::from_secs_f64(next as f64 / hz as f64);
                thread::sleep(deadline.saturating_sub(start.elapsed()));
            }
            let frame_start = Instant::now();
            let t = frame_start.duration_since(start).as_secs_f64();
            begin.push(t * 1000.);
            next = next.max((t * hz as f64).round() as u64) + 1;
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
            queue.submit([encoder.finish()]);
            submit.push(frame_start.elapsed().as_secs_f64() * 1000.);
            if (i + 1) % drain == 0 || i + 1 == frames {
                device.poll(gpu::PollType::wait_indefinitely())?;
                groups.push(start.elapsed().as_secs_f64() * 1000.);
            }
        }
        let ms = start.elapsed().as_secs_f64() * 1000.;
        if tick == u64::from(frames) {
            fs::write(capture, readback(&device, &queue, &target, &|| {})?)?;
        }
        println!(
            "{}",
            json!({"ms":ms,"starts":begin,"submit":submit,"groups":groups,"draws":draws})
        );
        io::stdout().flush()?;
    }
    Ok(())
}
