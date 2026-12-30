//! One untimed take on the original renderer, followed by a fresh Rust player.
use tide3d::{Frame, wgpu};
use tide3d_js::{NativeScene, OffscreenFrames};
use tide3d_three::{
    capture::{FORMAT, HEIGHT, WIDTH},
    tape::{Player, Recorder},
};

pub(super) fn capture(
    scene: &mut NativeScene,
    device: &wgpu::Device,
    queue: &wgpu::Queue,
    view: &wgpu::TextureView,
    count: u64,
) -> Result<Player, Box<dyn std::error::Error>> {
    let mut pending = OffscreenFrames::new(3);
    let mut recording = Recorder::start()?;
    for index in 0..count {
        pending.begin(device)?;
        let mut encoder = device.create_command_encoder(&Default::default());
        scene.draw(
            Frame {
                device,
                queue,
                target: view,
                format: FORMAT,
                size: (WIDTH, HEIGHT),
                encoder: &mut encoder,
            },
            index as f64 * 1000. / 60.,
        )?;
        recording.finish_frame()?;
        pending.submitted(queue.submit([encoder.finish()]));
    }
    pending.drain(device)?;
    Ok(recording.prepare(device, queue))
}
