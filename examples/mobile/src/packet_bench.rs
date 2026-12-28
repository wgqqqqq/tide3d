//! Same offscreen view and submission protocol on all native hosts.
use std::{fs, path::Path, time::Instant};
use tide3d::{Frame, wgpu as gpu};
use tide3d_three::{capture::*, packet::PreparedScene};

pub fn run(
    device: &gpu::Device,
    queue: &gpu::Queue,
    bytes: Vec<u8>,
    dest: &Path,
    stage: impl Fn(),
) -> Result<PreparedScene, Box<dyn std::error::Error>> {
    fs::create_dir_all(dest)?;
    let target = device.create_texture(&gpu::TextureDescriptor {
        label: Some("Tide3D prepared view"),
        size: SIZE,
        mip_level_count: 1,
        sample_count: 1,
        dimension: gpu::TextureDimension::D2,
        format: FORMAT,
        usage: gpu::TextureUsages::RENDER_ATTACHMENT | gpu::TextureUsages::COPY_SRC,
        view_formats: &[],
    });
    let view = target.create_view(&Default::default());
    let start = Instant::now();
    let mut scene = PreparedScene::new(device, queue, &bytes)?;
    let packet_bytes = bytes.len();
    drop(bytes);
    let setup = start.elapsed().as_secs_f64() * 1000.;
    let mut cpu = Vec::new();
    let mut completion = Vec::new();
    for i in 0..FRAMES {
        let start = Instant::now();
        let mut encoder = device.create_command_encoder(&Default::default());
        scene.draw(Frame {
            device,
            queue,
            encoder: &mut encoder,
            target: &view,
            format: FORMAT,
            size: (WIDTH, HEIGHT),
        })?;
        stage();
        queue.submit([encoder.finish()]);
        let submitted = start.elapsed().as_secs_f64() * 1000.;
        device.poll(gpu::PollType::wait_indefinitely())?;
        if i >= WARMUP {
            cpu.push(submitted);
            completion.push(start.elapsed().as_secs_f64() * 1000.);
        }
    }
    fs::write(
        dest.join("view.rgba"),
        readback(device, queue, &target, &stage)?,
    )?;
    let stats = scene.bridge();
    let info = device.adapter_info();
    let (median, p95) = percentiles(cpu.clone());
    let report = serde_json::json!({
        "type":"prepared-view","width":WIDTH,"height":HEIGHT,"frames":FRAMES,"warmup":WARMUP,
        "backend":format!("{:?}",info.backend),"adapter":info.name,"packetBytes":packet_bytes,
        "setupMs":setup,"cpu":cpu,"completion":completion,"median":median,"p95":p95,
        "draws":scene.draws(),"instances":scene.instances(),"path":scene.path(),
        "dispatches":stats.dispatches(),"debug":cfg!(debug_assertions)
    });
    let temp = dest.join("view.tmp");
    fs::write(&temp, serde_json::to_vec(&report)?)?;
    fs::rename(temp, dest.join("view.json"))?;
    eprintln!(
        "Tide3D prepared view: {} instances, {median:.2} ms CPU",
        scene.instances()
    );
    Ok(scene)
}
