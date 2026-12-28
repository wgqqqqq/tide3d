//! cargo run --release --features app --example instancing_raycast
//! Move over a sphere to color it once. Drag with the left button to orbit.
#[path = "common/instancing_raycast.rs"]
mod instancing_raycast;

use instancing_raycast::Raycast;
use std::{f32::consts::TAU, sync::Arc};
use tide3d::{Frame, SceneRenderer, wgpu as gpu};
use winit::{
    application::ApplicationHandler,
    event::{ElementState, MouseButton, WindowEvent},
    event_loop::{ActiveEventLoop, EventLoop},
    keyboard::{Key, NamedKey},
    window::{Window, WindowId},
};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

// A host-owned window exposes pointer events to the shared scene.
struct View {
    window: Arc<Window>,
    surface: gpu::Surface<'static>,
    config: gpu::SurfaceConfiguration,
    device: gpu::Device,
    queue: gpu::Queue,
    renderer: SceneRenderer,
}

impl View {
    fn open(events: &ActiveEventLoop, title: &str) -> Result<Self> {
        let attrs = Window::default_attributes()
            .with_title(title)
            .with_inner_size(winit::dpi::LogicalSize::new(1040., 650.));
        let window = Arc::new(events.create_window(attrs)?);
        let gpu = gpu::Instance::default();
        let surface = gpu.create_surface(window.clone())?;
        let adapter = pollster::block_on(gpu.request_adapter(&gpu::RequestAdapterOptions {
            compatible_surface: Some(&surface),
            ..Default::default()
        }))?;
        let (device, queue) = pollster::block_on(adapter.request_device(&Default::default()))?;
        let mut config = surface
            .get_default_config(&adapter, 1, 1)
            .ok_or("No surface format")?;
        if let Some(format) = surface
            .get_capabilities(&adapter)
            .formats
            .into_iter()
            .find(|f| {
                matches!(
                    f,
                    gpu::TextureFormat::Bgra8Unorm | gpu::TextureFormat::Rgba8Unorm
                )
            })
        {
            config.format = format;
        }
        config.width = 0;
        let renderer = SceneRenderer::new(&device);
        window.request_redraw();
        Ok(Self {
            window,
            surface,
            config,
            device,
            queue,
            renderer,
        })
    }

    fn draw(&mut self, demo: &mut Raycast, orbit: &mut Orbit) -> Result<bool> {
        use gpu::CurrentSurfaceTexture as Image;
        let size = self.window.inner_size();
        if size.width == 0 || size.height == 0 {
            return Ok(false);
        }
        if (self.config.width, self.config.height) != (size.width, size.height) {
            self.config.width = size.width;
            self.config.height = size.height;
            self.surface.configure(&self.device, &self.config);
        }
        let image = match self.surface.get_current_texture() {
            Image::Success(image) => image,
            Image::Suboptimal(image) => {
                self.config.width = 0;
                image
            }
            Image::Lost | Image::Outdated | Image::Timeout => {
                self.config.width = 0;
                self.window.request_redraw();
                return Ok(false);
            }
            Image::Occluded => return Ok(false),
            Image::Validation => return Err("Invalid presentation surface".into()),
        };
        let target = image.texture.create_view(&Default::default());
        orbit.update(demo, size.width as f32, size.height as f32);
        let mut encoder = self.device.create_command_encoder(&Default::default());
        self.renderer.render(
            Frame {
                device: &self.device,
                queue: &self.queue,
                encoder: &mut encoder,
                target: &target,
                format: self.config.format,
                size: (size.width, size.height),
            },
            &mut demo.app,
        )?;
        self.queue.submit([encoder.finish()]);
        self.queue.present(image);
        self.window.request_redraw();
        Ok(true)
    }
}

#[derive(Default)]
struct Orbit {
    cursor: Option<(f32, f32)>,
    dragging: bool,
    rotation: [f32; 2],
    pending: [f32; 2],
}

impl Orbit {
    fn moved(&mut self, x: f32, y: f32, height: f32) {
        if self.dragging
            && height > 0.
            && let Some((last_x, last_y)) = self.cursor
        {
            self.pending[0] -= TAU * (x - last_x) / height;
            self.pending[1] += TAU * (y - last_y) / height;
        }
        self.cursor = Some((x, y));
    }

    fn update(&mut self, demo: &mut Raycast, width: f32, height: f32) {
        // OrbitControls defaults to a damping factor of 0.05 per frame.
        for (angle, pending) in self.rotation.iter_mut().zip(&mut self.pending) {
            *angle += *pending * 0.05;
            *pending *= 0.95;
        }
        let elevation = (1_f32 / 3_f32.sqrt()).asin();
        let limit = TAU * 0.25 - 1e-6;
        self.rotation[1] = self.rotation[1].clamp(-limit - elevation, limit - elevation);
        let (x, y) = self.cursor.unwrap_or((width, 0.));
        let [yaw, pitch] = self.rotation;
        demo.frame(
            2. * x / width - 1.,
            1. - 2. * y / height,
            width / height,
            yaw,
            pitch,
        );
    }
}

struct Desktop {
    demo: Raycast,
    view: Option<View>,
    orbit: Orbit,
    remaining: Option<u32>,
    result: Result<()>,
}

impl ApplicationHandler for Desktop {
    fn resumed(&mut self, events: &ActiveEventLoop) {
        if self.view.is_none() {
            match View::open(events, &self.demo.app.title) {
                Ok(view) => self.view = Some(view),
                Err(e) => {
                    self.result = Err(e);
                    events.exit();
                }
            }
        }
    }

    fn suspended(&mut self, _: &ActiveEventLoop) {
        self.view = None;
    }

    fn window_event(&mut self, events: &ActiveEventLoop, _: WindowId, event: WindowEvent) {
        let Some(view) = &mut self.view else { return };
        match event {
            WindowEvent::CloseRequested => events.exit(),
            WindowEvent::KeyboardInput { event, .. }
                if event.logical_key == Key::Named(NamedKey::Escape) =>
            {
                events.exit()
            }
            WindowEvent::Focused(false) => self.orbit.dragging = false,
            WindowEvent::MouseInput {
                button: MouseButton::Left,
                state,
                ..
            } => {
                self.orbit.dragging = state == ElementState::Pressed;
            }
            WindowEvent::CursorMoved { position, .. } => {
                self.orbit.moved(
                    position.x as f32,
                    position.y as f32,
                    view.window.inner_size().height as f32,
                );
            }
            WindowEvent::Resized(_) | WindowEvent::Occluded(false) => view.window.request_redraw(),
            WindowEvent::RedrawRequested => match view.draw(&mut self.demo, &mut self.orbit) {
                Ok(true) => {
                    if let Some(remaining) = &mut self.remaining {
                        *remaining = remaining.saturating_sub(1);
                        if *remaining == 0 {
                            self.result = view
                                .device
                                .poll(gpu::PollType::wait_indefinitely())
                                .map(|_| ())
                                .map_err(Into::into);
                            let stats = view.renderer.stats();
                            println!(
                                "Tide3D / {} instances / {} draws",
                                stats.instances, stats.draw_calls
                            );
                            events.exit();
                        }
                    }
                }
                Ok(false) => {}
                Err(e) => {
                    self.result = Err(e);
                    events.exit();
                }
            },
            _ => {}
        }
    }
}

fn main() -> Result<()> {
    let mut desktop = Desktop {
        demo: Raycast::new(),
        view: None,
        orbit: Orbit::default(),
        remaining: std::env::var("TIDE_FRAME_LIMIT")
            .ok()
            .and_then(|s| s.parse().ok()),
        result: Ok(()),
    };
    EventLoop::new()?.run_app(&mut desktop)?;
    desktop.result
}
