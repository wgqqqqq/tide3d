//! Probe-driven captures share one file contract on a window and offscreen.
//! The offscreen loop never creates an event loop or a presentation surface.
use crate::{NativeScene, OffscreenFrames, Stats};
use std::{fs, path::Path};
use tide3d::{Frame, wgpu as gpu};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

pub struct Capture<'a> {
    pub texture: &'a gpu::Texture,
    pub surface: bool,
    /// Win32 fallback already read these pixels back for the window.
    pub blit_pixels: Option<&'a [u8]>,
    pub offscreen_frames: u64,
    pub pending: &'a mut OffscreenFrames,
}

fn valid_label(tag: &str) -> bool {
    !tag.is_empty()
        && tag.len() <= 64
        && tag.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

impl Capture<'_> {
    /// Return true at the explicit final checkpoint, including a no-image one.
    pub fn record(
        self,
        device: &gpu::Device,
        queue: &gpu::Queue,
        dir: &Path,
        scene: &NativeScene,
        stats: &Stats,
    ) -> Result<bool> {
        let state = scene.probe()?;
        if let Some(tag) = state["capture"].as_str() {
            if !valid_label(tag) {
                return Err("Invalid capture label".into());
            }
            let readback;
            let (pixels, presentation) = match self.blit_pixels {
                Some(pixels) => (pixels, "win32-blit"),
                None => {
                    readback =
                        tide3d_three::capture::readback(device, queue, self.texture, &|| {})?;
                    self.pending.drained();
                    (
                        readback.as_slice(),
                        if self.surface {
                            "wgpu-surface"
                        } else {
                            "offscreen"
                        },
                    )
                }
            };
            fs::write(dir.join(format!("{tag}.rgba")), pixels)?;
            let data = serde_json::json!({
                "size":[self.texture.width(),self.texture.height()], "state":state, "draws":stats.draws,
                "instances":stats.instances, "surface":self.surface,
                "offscreenFrames":self.offscreen_frames, "presentation":presentation,
                "backend":format!("{:?}",device.adapter_info().backend)
            });
            fs::write(
                dir.join(format!("{tag}.json")),
                serde_json::to_vec_pretty(&data)?,
            )?;
        }
        Ok(state["done"] == true)
    }
}

pub fn offscreen(
    device: &gpu::Device,
    queue: &gpu::Queue,
    source: &str,
    dir: &Path,
    size: (u32, u32),
    limit: u32,
) -> Result<()> {
    let max = device.limits().max_texture_dimension_2d;
    if size.0 == 0 || size.1 == 0 || size.0 > max || size.1 > max || limit == 0 {
        return Err("Invalid capture dimensions or frame limit".into());
    }
    fs::create_dir_all(dir)?;
    let format = tide3d_three::capture::FORMAT;
    let texture = device.create_texture(&gpu::TextureDescriptor {
        label: Some("Offscreen replay"),
        size: gpu::Extent3d {
            width: size.0,
            height: size.1,
            depth_or_array_layers: 1,
        },
        mip_level_count: 1,
        sample_count: 1,
        dimension: gpu::TextureDimension::D2,
        format,
        usage: gpu::TextureUsages::RENDER_ATTACHMENT | gpu::TextureUsages::COPY_SRC,
        view_formats: &[],
    });
    let target = texture.create_view(&Default::default());
    let mut scene = NativeScene::new(device, queue, source, size.0, size.1)?;
    let mut pending = OffscreenFrames::default();
    for tick in 0..limit {
        pending.begin(device)?;
        let mut encoder = device.create_command_encoder(&Default::default());
        let stats = scene.draw(
            Frame {
                device,
                queue,
                target: &target,
                encoder: &mut encoder,
                format,
                size,
            },
            f64::from(tick) * 1000. / 60.,
        )?;
        pending.submitted(queue.submit([encoder.finish()]));
        let frame = Capture {
            texture: &texture,
            surface: false,
            blit_pixels: None,
            offscreen_frames: u64::from(tick) + 1,
            pending: &mut pending,
        };
        if frame.record(device, queue, dir, &scene, &stats)? {
            return Ok(());
        }
    }
    Err("Frame limit reached before the replay reported done".into())
}

#[test]
fn capture_labels_cannot_escape_the_recording_directory() {
    assert!(valid_label("hero-1"));
    for label in ["", "..", "a/b", "a\\b", "..-name", &"a".repeat(65)] {
        assert!(!valid_label(label));
    }
}
