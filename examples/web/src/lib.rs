//! The browser owns input and animation timing. Game state and rendering are
//! shared with the native island example.
#![cfg(target_arch = "wasm32")]
#![forbid(unsafe_code)]

#[path = "../../common/mod.rs"]
mod common;
#[path = "../../common/game.rs"]
mod game;

use std::sync::{Arc, OnceLock};
use tide3d::{Frame, Renderer, wgpu as gpu};
use wasm_bindgen::prelude::*;
use web_sys::HtmlCanvasElement;

fn error(message: impl AsRef<str>) -> JsValue {
    js_sys::Error::new(message.as_ref()).into()
}

fn create_surface(
    instance: &gpu::Instance,
    canvas: &HtmlCanvasElement,
) -> Result<gpu::Surface<'static>, JsValue> {
    instance
        .create_surface(gpu::SurfaceTarget::Canvas(canvas.clone()))
        .map_err(|e| error(format!("Could not create a WebGPU canvas: {e}")))
}

#[wasm_bindgen]
pub struct WebIsland {
    game: game::Island,
    canvas: HtmlCanvasElement,
    instance: gpu::Instance,
    surface: gpu::Surface<'static>,
    config: gpu::SurfaceConfiguration,
    device: gpu::Device,
    queue: gpu::Queue,
    renderer: Renderer,
    adapter: String,
    fault: Arc<OnceLock<String>>,
    reconfigure: bool,
}

#[wasm_bindgen(js_name = createIsland)]
pub async fn create_island(canvas: HtmlCanvasElement) -> Result<WebIsland, JsValue> {
    let instance = gpu::Instance::new(gpu::InstanceDescriptor {
        backends: gpu::Backends::BROWSER_WEBGPU,
        ..gpu::InstanceDescriptor::new_without_display_handle()
    });
    let surface = create_surface(&instance, &canvas)?;
    let adapter = instance
        .request_adapter(&gpu::RequestAdapterOptions {
            compatible_surface: Some(&surface),
            ..Default::default()
        })
        .await
        .map_err(|e| {
            error(format!(
                "WebGPU adapter unavailable. Use HTTPS or localhost in a WebGPU browser. {e}"
            ))
        })?;
    let config = surface
        .get_default_config(&adapter, 1, 1)
        .ok_or_else(|| error("WebGPU has no compatible canvas configuration."))?;
    if !matches!(
        config.format,
        gpu::TextureFormat::Rgba8Unorm | gpu::TextureFormat::Bgra8Unorm
    ) {
        return Err(error("The canvas requires RGBA8Unorm or BGRA8Unorm."));
    }
    let info = adapter.get_info();
    let label = if info.name.trim().is_empty() {
        "WebGPU".to_owned()
    } else {
        format!("WebGPU · {}", info.name)
    };
    let (device, queue) = adapter
        .request_device(&Default::default())
        .await
        .map_err(|e| error(format!("Could not open the WebGPU device: {e}")))?;

    // The JS-facing draw method is synchronous. Report asynchronous device
    // failures on its next call instead of looping on a lost surface.
    let fault = Arc::new(OnceLock::new());
    let lost = fault.clone();
    device.set_device_lost_callback(move |reason, message| {
        let _ = lost.set(format!(
            "WebGPU device lost ({reason:?}). Reload the page. {message}"
        ));
    });
    let uncaptured = fault.clone();
    device.on_uncaptured_error(Arc::new(move |e: gpu::Error| {
        let _ = uncaptured.set(format!("WebGPU rendering failed: {e}"));
    }));

    // Validate both the shadow pipeline and the lazily created color pipeline
    // before resolving the initialization promise.
    let validation = device.push_error_scope(gpu::ErrorFilter::Validation);
    let renderer = Renderer::with_finish(&device, common::FINISH);
    let mut host = WebIsland {
        game: game::Island::new(),
        canvas,
        instance,
        surface,
        config,
        device,
        queue,
        renderer,
        adapter: label,
        fault,
        reconfigure: true,
    };
    host.resize(host.canvas.width(), host.canvas.height());
    host.draw()?;
    if let Some(e) = validation.pop().await {
        return Err(error(format!("WebGPU initialization failed: {e}")));
    }
    Ok(host)
}

#[wasm_bindgen]
impl WebIsland {
    /// Dimensions are physical pixels. Preserve the aspect ratio if either
    /// dimension exceeds the device limit. A zero-sized canvas suspends drawing.
    pub fn resize(&mut self, width: u32, height: u32) {
        if width == 0 || height == 0 {
            self.config.width = 0;
            self.config.height = 0;
            return;
        }
        let limit = self.device.limits().max_texture_dimension_2d;
        let scale = f64::from(limit) / f64::from(width.max(height).max(limit));
        let width = ((f64::from(width) * scale).round() as u32).max(1);
        let height = ((f64::from(height) * scale).round() as u32).max(1);
        if self.reconfigure || (width, height) != (self.config.width, self.config.height) {
            self.config.width = width;
            self.config.height = height;
            // wgpu's WebGPU backend sets the canvas backing size on configure.
            self.surface.configure(&self.device, &self.config);
            self.reconfigure = false;
        }
    }

    /// Returns true only if a frame has been submitted to the WebGPU queue.
    pub fn draw(&mut self) -> Result<bool, JsValue> {
        use gpu::CurrentSurfaceTexture as Texture;

        if let Some(message) = self.fault.get() {
            return Err(error(message));
        }
        let size = (self.config.width, self.config.height);
        if size.0 == 0 || size.1 == 0 {
            return Ok(false);
        }
        if self.reconfigure {
            self.surface.configure(&self.device, &self.config);
            self.reconfigure = false;
        }
        let mut output = self.surface.get_current_texture();
        if matches!(output, Texture::Lost | Texture::Outdated) {
            if matches!(output, Texture::Lost) {
                self.surface = create_surface(&self.instance, &self.canvas)?;
            }
            self.surface.configure(&self.device, &self.config);
            output = self.surface.get_current_texture();
        }
        let frame = match output {
            Texture::Success(frame) => frame,
            Texture::Suboptimal(frame) => {
                self.reconfigure = true;
                frame
            }
            Texture::Timeout | Texture::Occluded => return Ok(false),
            Texture::Lost | Texture::Outdated => {
                return Err(error("Could not restore the WebGPU canvas."));
            }
            Texture::Validation => return Err(error("WebGPU rejected the canvas configuration.")),
        };
        self.renderer
            .sync(&self.device, &self.queue, self.game.instances());
        let target = frame.texture.create_view(&Default::default());
        let mut encoder = self.device.create_command_encoder(&Default::default());
        self.renderer.draw(
            Frame {
                device: &self.device,
                queue: &self.queue,
                target: &target,
                format: self.config.format,
                size,
                encoder: &mut encoder,
            },
            &self.game.camera(),
        );
        self.queue.submit([encoder.finish()]);
        self.queue.present(frame);
        Ok(true)
    }

    pub fn advance(&mut self, seconds: f32, x: f32, z: f32) {
        self.game.advance(seconds, x, z);
    }

    pub fn orbit(&mut self, radians: f32) {
        self.game.orbit(radians);
    }

    pub fn zoom_by(&mut self, factor: f32) {
        self.game.zoom_by(factor);
    }

    pub fn reset(&mut self) {
        self.game.reset();
    }

    pub fn docked(&self) -> bool {
        self.game.docked()
    }

    pub fn boat_matrix(&self) -> Vec<f32> {
        self.game.boat_matrix().to_vec()
    }

    pub fn replay(&mut self) {
        self.game.replay();
    }

    pub fn replay_frame(&mut self, tick: u32) -> bool {
        self.game.replay_frame(tick)
    }

    /// Position of the pier in normalized canvas coordinates (top-left origin).
    pub fn pier_uv(&self, aspect: f32) -> Vec<f32> {
        let point = self
            .game
            .camera()
            .view_projection(aspect)
            .project_point3(tide3d::Vec3::new(-1.8, 0.46, 6.1));
        vec![0.5 + 0.5 * point.x, 0.5 - 0.5 * point.y]
    }

    pub fn adapter(&self) -> String {
        self.adapter.clone()
    }
}
