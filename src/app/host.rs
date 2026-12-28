//! Minimal owned surface shared by the native and browser starter hosts.
use super::{App, AppResult, SceneRenderer, Time};
use crate::Frame;
use std::sync::{Arc, OnceLock};
use wgpu::{self as gpu, CurrentSurfaceTexture as Image};

#[cfg(not(target_arch = "wasm32"))]
mod desktop;
#[cfg(not(target_arch = "wasm32"))]
pub(super) use desktop::run;
#[cfg(target_arch = "wasm32")]
mod web;
#[cfg(target_arch = "wasm32")]
pub(super) use web::run;

struct Surface {
    surface: gpu::Surface<'static>,
    config: gpu::SurfaceConfiguration,
    device: gpu::Device,
    queue: gpu::Queue,
    renderer: SceneRenderer,
    fault: Arc<OnceLock<String>>,
    configured: bool,
}

enum Outcome {
    Presented,
    Retry,
    Lost,
    Idle,
}

// Keep compute on adapters with four storage buffers. The last profile
// requests no compute or storage capabilities and selects direct drawing.
fn required_limits(available: gpu::Limits) -> gpu::Limits {
    let standard = gpu::Limits::default();
    if standard.check_limits(&available) {
        return standard;
    }
    let fit = |limits: gpu::Limits| {
        limits
            .using_resolution(available.clone())
            .using_alignment(available.clone())
    };
    let reduced = fit(gpu::Limits::downlevel_defaults());
    if reduced.check_limits(&available) {
        reduced
    } else {
        fit(gpu::Limits::downlevel_webgl2_defaults())
    }
}

impl Surface {
    async fn open(
        instance: &gpu::Instance,
        surface: gpu::Surface<'static>,
    ) -> Result<Self, String> {
        let adapter = instance
            .request_adapter(&gpu::RequestAdapterOptions {
                compatible_surface: Some(&surface),
                ..Default::default()
            })
            .await
            .map_err(|e| format!("No compatible GPU ({e})"))?;
        let mut config = surface
            .get_default_config(&adapter, 1, 1)
            .ok_or("No surface format")?;
        config.format = surface
            .get_capabilities(&adapter)
            .formats
            .into_iter()
            .find(|f| {
                matches!(
                    f,
                    gpu::TextureFormat::Bgra8Unorm | gpu::TextureFormat::Rgba8Unorm
                )
            })
            .ok_or("Expected a BGRA8 or RGBA8 unorm surface")?;
        let (device, queue) = adapter
            .request_device(&gpu::DeviceDescriptor {
                required_limits: required_limits(adapter.limits()),
                ..Default::default()
            })
            .await
            .map_err(|e| e.to_string())?;
        let fault = Arc::new(OnceLock::new());
        let lost = fault.clone();
        device.set_device_lost_callback(move |reason, message| {
            let _ = lost.set(format!("Device lost ({reason:?}) {message}"));
        });
        let error = fault.clone();
        device.on_uncaptured_error(Arc::new(move |e: gpu::Error| {
            let _ = error.set(e.to_string());
        }));
        let renderer = SceneRenderer::new(&device);
        Ok(Self {
            surface,
            config,
            device,
            queue,
            renderer,
            configured: false,
            fault,
        })
    }
    fn draw(&mut self, app: &mut App, size: (u32, u32)) -> Result<Outcome, String> {
        if let Some(message) = self.fault.get() {
            return Err(message.clone());
        }
        if size.0 == 0 || size.1 == 0 {
            self.configured = false;
            return Ok(Outcome::Idle);
        }
        let factor = (self.device.limits().max_texture_dimension_2d as f64
            / size.0.max(size.1) as f64)
            .min(1.);
        let scale = |x| ((f64::from(x) * factor).round() as u32).max(1);
        let size = (scale(size.0), scale(size.1));
        if !self.configured || size != (self.config.width, self.config.height) {
            self.config.width = size.0;
            self.config.height = size.1;
            self.surface.configure(&self.device, &self.config);
            self.configured = true;
        }
        let image = match self.surface.get_current_texture() {
            Image::Success(image) => image,
            Image::Suboptimal(image) => {
                self.configured = false;
                image
            }
            Image::Timeout => return Ok(Outcome::Retry),
            Image::Occluded => return Ok(Outcome::Idle),
            Image::Outdated => {
                self.configured = false;
                return Ok(Outcome::Retry);
            }
            Image::Lost => return Ok(Outcome::Lost),
            Image::Validation => return Err("Invalid GPU surface configuration".into()),
        };
        let target = image.texture.create_view(&Default::default());
        let mut encoder = self.device.create_command_encoder(&Default::default());
        self.renderer.render(
            Frame {
                device: &self.device,
                queue: &self.queue,
                encoder: &mut encoder,
                target: &target,
                format: self.config.format,
                size,
            },
            app,
        )?;
        self.queue.submit([encoder.finish()]);
        self.queue.present(image);
        Ok(Outcome::Presented)
    }
}

#[derive(Default)]
struct Clock {
    last: Option<f64>,
    elapsed: f64,
}
impl Clock {
    fn tick(&mut self, seconds: f64, size: (u32, u32)) -> Time {
        let delta = self
            .last
            .replace(seconds)
            .map_or(0., |last| (seconds - last).clamp(0., 0.1));
        self.elapsed += delta;
        Time {
            elapsed: self.elapsed as f32,
            delta: delta as f32,
            aspect: size.0 as f32 / size.1 as f32,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn device_profiles_keep_compute_when_available() {
        for limits in [
            gpu::Limits::default(),
            gpu::Limits::downlevel_defaults(),
            gpu::Limits::downlevel_webgl2_defaults(),
        ] {
            assert_eq!(required_limits(limits.clone()), limits);
        }
    }

    #[test]
    fn callback_tracks_resizes_before_drawing() {
        let mut clock = Clock::default();
        let first = clock.tick(10., (800, 400));
        assert_eq!((first.delta, first.aspect), (0., 2.));
        assert_eq!(clock.tick(10.05, (400, 800)).aspect, 0.5);
    }
}
