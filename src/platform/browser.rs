//! WebGPU canvas shared by the example host and JS bindings.
use crate::{Frame, wgpu as gpu};
use std::sync::{Arc, OnceLock};
use wasm_bindgen::JsValue;
use web_sys::HtmlCanvasElement;

pub fn error(message: impl AsRef<str>) -> JsValue {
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

pub struct Surface {
    canvas: HtmlCanvasElement,
    instance: gpu::Instance,
    surface: gpu::Surface<'static>,
    pub config: gpu::SurfaceConfiguration,
    pub device: gpu::Device,
    pub queue: gpu::Queue,

    pub adapter: String,
    fault: Arc<OnceLock<String>>,
    reconfigure: bool,
}

pub async fn open(canvas: HtmlCanvasElement) -> Result<Surface, JsValue> {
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
    let required_features = crate::driven::optional_features(&adapter);
    let (device, queue) = adapter
        .request_device(&gpu::DeviceDescriptor {
            required_features,
            ..Default::default()
        })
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

    let mut host = Surface {
        canvas,
        instance,
        surface,
        config,
        device,
        queue,
        adapter: label,
        fault,
        reconfigure: true,
    };
    host.resize(host.canvas.width(), host.canvas.height());
    Ok(host)
}

impl Surface {
    /// Dimensions are physical pixels. Preserve the aspect ratio if either
    /// dimension exceeds the device limit. A zero-sized canvas suspends drawing.
    pub fn resize(&mut self, width: u32, height: u32) {
        if width == 0 || height == 0 {
            self.config.width = 0;
            self.config.height = 0;
            return;
        }
        // A WebGPU limits query reads the full set of device properties from JS.
        if !self.reconfigure && (width, height) == (self.config.width, self.config.height) {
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
    pub fn draw(
        &mut self,
        record: impl FnOnce(Frame<'_>) -> Result<(), String>,
    ) -> Result<bool, JsValue> {
        self.draw_with_passes(&mut None, record)
    }

    /// Append the canvas pass to an offscreen encoder on this device.
    /// Take it only on success. On a skipped frame or error the caller can
    /// still submit prior work. Validate before recording any canvas commands.
    pub fn draw_with_passes(
        &mut self,
        passes: &mut Option<gpu::CommandEncoder>,
        record: impl FnOnce(Frame<'_>) -> Result<(), String>,
    ) -> Result<bool, JsValue> {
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
        let target = frame.texture.create_view(&Default::default());
        let encoder =
            passes.get_or_insert_with(|| self.device.create_command_encoder(&Default::default()));
        record(Frame {
            device: &self.device,
            queue: &self.queue,
            target: &target,
            format: self.config.format,
            size,
            encoder,
        })
        .map_err(error)?;
        self.queue.submit([passes.take().unwrap().finish()]);
        self.queue.present(frame);
        Ok(true)
    }
}
