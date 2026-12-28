//! The browser owns input and animation timing. Game state and rendering are
//! shared with the native island example.
#![cfg(target_arch = "wasm32")]
#![forbid(unsafe_code)]

#[allow(dead_code)]
#[path = "../../atoll.rs"]
mod atoll;
#[allow(dead_code)]
#[path = "../../aurora.rs"]
mod aurora;
mod effects;
#[allow(dead_code)]
#[path = "../../expedition.rs"]
mod expedition;

#[path = "../../common/mod.rs"]
mod common;
#[path = "../../common/game.rs"]
mod game;
#[path = "../../common/reef.rs"]
mod reef;
#[allow(dead_code)]
#[path = "../../relay.rs"]
mod relay;

use std::sync::{Arc, OnceLock};
use tide3d::{Frame, Renderer, wgpu as gpu};
use tide3d_assets::{AssetCache, Handle};
use wasm_bindgen::prelude::*;
use web_sys::HtmlCanvasElement;

fn error(message: impl AsRef<str>) -> JsValue {
    js_sys::Error::new(message.as_ref()).into()
}

/// The HUD only needs a notification on pickup, finish or restart.
#[wasm_bindgen]
pub fn start_expedition(canvas: HtmlCanvasElement) -> Result<(), JsValue> {
    use tide3d::GameLoop;
    let (app, game) = expedition::build().map_err(error)?;
    let mut run = GameLoop::new(game);
    let mut last = None;
    app.run(move |app, time| {
        run.advance(app, time);
        let state = (run.game.collected(), run.game.finished());
        if last != Some(state) {
            let _ =
                canvas.set_attribute("data-state", &format!("{},{}", state.0, u8::from(state.1)));
            last = Some(state);
        }
    })
    .map_err(error)
}

#[wasm_bindgen]
pub fn start_aurora(canvas: HtmlCanvasElement) -> Result<(), JsValue> {
    let (app, game) = aurora::build().map_err(error)?;
    let mut run = tide3d::GameLoop::new(game);
    let mut last = None;
    app.run(move |app, time| {
        run.advance(app, time);
        let state = run.game.progress();
        if last != Some(state) {
            let _ =
                canvas.set_attribute("data-state", &format!("{},{}", state.0, u8::from(state.1)));
            last = Some(state);
        }
    })
    .map_err(error)
}

#[wasm_bindgen]
pub fn start_relay(canvas: HtmlCanvasElement) -> Result<(), JsValue> {
    let (app, game) = relay::build().map_err(error)?;
    let mut run = tide3d::GameLoop::new(game);
    let mut previous = None;
    app.run(move |app, time| {
        run.advance(app, time);
        let now = (run.game.progress(), run.game.elapsed_ms() / 10);
        if previous != Some(now) {
            let ([speed, meters, score, total, phase], elapsed) = now;
            let _ = canvas.set_attribute(
                "data-state",
                &format!(
                    "{speed},{meters},{score},{total},{phase},{elapsed},{}",
                    relay::LENGTH
                ),
            );
            previous = Some(now);
        }
    })
    .map_err(error)
}

#[wasm_bindgen]
pub fn start_atoll(canvas: HtmlCanvasElement) -> Result<(), JsValue> {
    let (app, game) = atoll::build().map_err(error)?;
    let mut run = tide3d::GameLoop::new(game);
    let mut last = None;
    app.run(move |app, time| {
        run.advance(app, time);
        let listener = run.game.position();
        effects::play(&mut run.game.sounds, listener);
        let (count, won) = run.game.progress();
        let cell = run.game.cell();
        let state = (count, won, cell);
        if last != Some(state) {
            let _ = canvas.set_attribute("data-state", &format!("{count},{}", u8::from(won)));
            let _ = canvas.set_attribute("data-cell", &format!("{},{}", cell.x, cell.z));
            last = Some(state);
        }
    })
    .map_err(error)
}

fn create_surface(
    instance: &gpu::Instance,
    canvas: &HtmlCanvasElement,
) -> Result<gpu::Surface<'static>, JsValue> {
    instance
        .create_surface(gpu::SurfaceTarget::Canvas(canvas.clone()))
        .map_err(|e| error(format!("Could not create a WebGPU canvas: {e}")))
}

struct Surface {
    canvas: HtmlCanvasElement,
    instance: gpu::Instance,
    surface: gpu::Surface<'static>,
    config: gpu::SurfaceConfiguration,
    device: gpu::Device,
    queue: gpu::Queue,

    adapter: String,
    fault: Arc<OnceLock<String>>,
    reconfigure: bool,
}

async fn open(canvas: HtmlCanvasElement) -> Result<Surface, JsValue> {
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
    fn draw(
        &mut self,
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
        let mut encoder = self.device.create_command_encoder(&Default::default());
        record(Frame {
            device: &self.device,
            queue: &self.queue,
            target: &target,
            format: self.config.format,
            size,
            encoder: &mut encoder,
        })
        .map_err(error)?;
        self.queue.submit([encoder.finish()]);
        self.queue.present(frame);
        Ok(true)
    }
}

#[wasm_bindgen]
pub struct WebIsland {
    surface: Surface,
    renderer: Renderer,
    game: game::Island,
    mission: bool,
}

#[wasm_bindgen(js_name = createIsland)]
pub async fn create_island(
    canvas: HtmlCanvasElement,
    mission: bool,
    cull: bool,
) -> Result<WebIsland, JsValue> {
    let surface = open(canvas).await?;
    let validation = surface
        .device
        .push_error_scope(gpu::ErrorFilter::Validation);
    let mut renderer = Renderer::with_finish(&surface.device, common::FINISH);
    if cull {
        renderer.set_gpu_culling(&surface.device, true);
    }
    let mut host = WebIsland {
        surface,
        renderer,
        game: if mission {
            game::Island::mission()
        } else {
            game::Island::new()
        },
        mission,
    };
    host.draw()?;
    if let Some(e) = validation.pop().await {
        return Err(error(format!("Island pipeline: {e}")));
    }
    Ok(host)
}

#[wasm_bindgen]
impl WebIsland {
    pub fn resize(&mut self, width: u32, height: u32) {
        self.surface.resize(width, height);
    }
    pub fn draw(&mut self) -> Result<bool, JsValue> {
        self.surface.draw(|frame| {
            self.renderer
                .sync(frame.device, frame.queue, self.game.instances());
            self.renderer.draw(frame, &self.game.camera());
            Ok(())
        })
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
        if self.mission {
            self.game.reset();
            for t in 0..self.game.mission_ticks() {
                self.game.mission_frame(t);
            }
        } else {
            self.game.replay();
        }
    }

    pub fn replay_frame(&mut self, tick: u32) -> bool {
        if self.mission {
            self.game.mission_frame(tick)
        } else {
            self.game.replay_frame(tick)
        }
    }
    pub fn collected(&self) -> u32 {
        self.game.collected()
    }
    pub fn gpu_culling(&self) -> bool {
        self.renderer.gpu_culling()
    }
    pub fn buoy_uv(&self, aspect: f32) -> Vec<f32> {
        let vp = self.game.camera().view_projection(aspect);
        self.game
            .buoys()
            .into_iter()
            .flat_map(|position| {
                let Some(p) = position else { return [-1., -1.] };
                let point = vp.project_point3(p);
                [0.5 + 0.5 * point.x, 0.5 - 0.5 * point.y]
            })
            .collect()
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
        self.surface.adapter.clone()
    }
}

#[wasm_bindgen]
pub struct WebReef {
    surface: Surface,
    reef: reef::Reef,
    cache: AssetCache<Vec<u8>>,
    asset: Handle<Vec<u8>>,
}

#[wasm_bindgen(js_name = createReef)]
pub async fn create_reef(canvas: HtmlCanvasElement, bytes: Vec<u8>) -> Result<WebReef, JsValue> {
    let surface = open(canvas).await?;
    let validation = surface
        .device
        .push_error_scope(gpu::ErrorFilter::Validation);
    let reef = reef::Reef::with_gpu(&surface.device, &surface.queue, &bytes).map_err(error)?;
    let cache = AssetCache::new();
    let (asset, ticket) = cache.request("reef.glb");
    ticket.expect("new cache").complete(Ok(bytes));
    let mut host = WebReef {
        surface,
        reef,
        cache,
        asset,
    };
    host.draw(0., -0.32, 0.12, 1.)?;
    if let Some(e) = validation.pop().await {
        return Err(error(format!("Mesh pipeline: {e}")));
    }
    Ok(host)
}

#[wasm_bindgen]
impl WebReef {
    pub fn gpu_skinning(&self) -> bool {
        self.reef.gpu_skinning()
    }
    pub fn version(&self) -> u32 {
        self.asset.version() as u32
    }
    pub fn reload(&mut self, bytes: Vec<u8>) -> Result<(), JsValue> {
        let (_, ticket) = self.cache.reload("reef.glb");
        match reef::Reef::with_gpu(&self.surface.device, &self.surface.queue, &bytes) {
            Ok(candidate) => {
                if ticket.complete(Ok(bytes)) {
                    self.reef = candidate;
                }
                Ok(())
            }
            Err(reason) => {
                ticket.complete(Err(reason.clone()));
                Err(error(reason))
            }
        }
    }
    pub fn resize(&mut self, width: u32, height: u32) {
        self.surface.resize(width, height);
    }
    pub fn duration(&self) -> f32 {
        self.reef.model.duration()
    }
    pub fn triangles(&self) -> usize {
        self.reef
            .model
            .meshes()
            .iter()
            .map(|m| m.indices.len() / 3)
            .sum()
    }
    pub fn draw(&mut self, seconds: f32, yaw: f32, pitch: f32, zoom: f32) -> Result<bool, JsValue> {
        if ![seconds, yaw, pitch, zoom].iter().all(|x| x.is_finite()) {
            return Err(error("Invalid view parameters"));
        }
        self.surface
            .draw(|frame| self.reef.draw(frame, seconds, yaw, pitch, zoom))
    }
}

mod compare;
mod observatory;
