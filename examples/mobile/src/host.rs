use crate::{
    common,
    controls::{Controls, Gesture},
    game::Island,
};
use std::{
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::Instant,
};
use tide3d::{
    Frame, Renderer,
    wgpu::{self as gpu, CurrentSurfaceTexture as Image},
};
use winit::{
    application::ApplicationHandler,
    event::{Touch, TouchPhase, WindowEvent},
    event_loop::{ActiveEventLoop, EventLoop},
    window::{Window, WindowId},
};

#[cfg(target_os = "android")]
const BACKEND: gpu::Backends = gpu::Backends::VULKAN;
#[cfg(target_os = "ios")]
const BACKEND: gpu::Backends = gpu::Backends::METAL;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

enum Draw {
    Presented,
    Retry,
    Wait,
    Lost,
}

struct View {
    surface: gpu::Surface<'static>,
    config: gpu::SurfaceConfiguration,
    device: gpu::Device,
    queue: gpu::Queue,
    renderer: Renderer,
    configured: bool,
    lost: Arc<AtomicBool>,
}

impl View {
    fn new(window: Arc<Window>) -> Result<Self> {
        let instance = gpu::Instance::new(gpu::InstanceDescriptor {
            backends: BACKEND,
            ..gpu::InstanceDescriptor::new_without_display_handle()
        });
        let surface = instance.create_surface(window)?;
        let adapter = pollster::block_on(instance.request_adapter(&gpu::RequestAdapterOptions {
            compatible_surface: Some(&surface),
            ..Default::default()
        }))?;
        let mut config = surface
            .get_default_config(&adapter, 1, 1)
            .ok_or("No canvas configuration")?;
        config.format = surface
            .get_capabilities(&adapter)
            .formats
            .into_iter()
            .find(|format| {
                matches!(
                    format,
                    gpu::TextureFormat::Rgba8Unorm | gpu::TextureFormat::Bgra8Unorm
                )
            })
            .ok_or("Tide3D needs an RGBA8 or BGRA8 unorm target")?;
        // Mobile adapters can expose 15 inter-stage variables, one fewer
        // than wgpu's desktop defaults. Use the limits this renderer needs
        // while allowing the native display resolution.
        let descriptor = gpu::DeviceDescriptor {
            required_limits: gpu::Limits::downlevel_defaults()
                .using_resolution(adapter.limits())
                .using_alignment(adapter.limits()),
            ..Default::default()
        };
        let (device, queue) = pollster::block_on(adapter.request_device(&descriptor))?;
        let lost = Arc::new(AtomicBool::new(false));
        let signal = lost.clone();
        device.set_device_lost_callback(move |_, _| signal.store(true, Ordering::Release));
        let info = adapter.get_info();
        eprintln!(
            "Tide3D mobile / {:?} / {} / {:?}",
            info.backend, info.name, config.format
        );
        let renderer = Renderer::with_finish(&device, common::FINISH);
        Ok(Self {
            surface,
            config,
            device,
            queue,
            renderer,
            configured: false,
            lost,
        })
    }

    fn draw(&mut self, window: &Window, game: &mut Island) -> Result<Draw> {
        if self.lost.load(Ordering::Acquire) {
            return Ok(Draw::Lost);
        }
        let size = window.inner_size();
        if size.width == 0 || size.height == 0 {
            self.configured = false;
            return Ok(Draw::Wait);
        }
        if !self.configured || (size.width, size.height) != (self.config.width, self.config.height)
        {
            self.config.width = size.width;
            self.config.height = size.height;
            self.surface.configure(&self.device, &self.config);
            self.configured = true;
        }
        let image = match self.surface.get_current_texture() {
            Image::Success(image) => image,
            Image::Suboptimal(image) => {
                self.configured = false;
                image
            }
            Image::Lost => return Ok(Draw::Lost),
            Image::Timeout => return Ok(Draw::Retry),
            Image::Occluded => return Ok(Draw::Wait),
            Image::Outdated => {
                self.configured = false;
                return Ok(Draw::Retry);
            }
            Image::Validation => return Err("Invalid surface".into()),
        };
        self.renderer
            .sync(&self.device, &self.queue, game.instances());
        let target = image.texture.create_view(&Default::default());
        let mut encoder = self.device.create_command_encoder(&Default::default());
        self.renderer.draw(
            Frame {
                device: &self.device,
                queue: &self.queue,
                target: &target,
                format: self.config.format,
                size: (size.width, size.height),
                encoder: &mut encoder,
            },
            &game.camera(),
        );
        self.queue.submit([encoder.finish()]);
        window.pre_present_notify();
        self.queue.present(image);
        Ok(Draw::Presented)
    }
}

struct App {
    // Surface and GPU handles are released together while the CPU game survives.
    view: Option<View>,
    window: Option<Arc<Window>>,
    game: Island,
    controls: Controls,
    last: Option<Instant>,
    occluded: bool,
    failures: u32,
}

impl App {
    fn pause_motion(&mut self) {
        self.controls = Controls::default();
        self.last = None;
        self.game.advance(0., 0., 0.);
    }

    fn suspend(&mut self) {
        self.pause_motion();
        self.view = None;
        self.window = None;
    }

    fn touch(&mut self, touch: Touch, size: [f32; 2]) {
        let point = [touch.location.x as f32, touch.location.y as f32];
        let gesture = match touch.phase {
            TouchPhase::Started if self.game.docked() => Gesture::Reset,
            TouchPhase::Started => self.controls.start(touch.id, point),
            TouchPhase::Moved => self.controls.drag(touch.id, point, size),
            TouchPhase::Ended | TouchPhase::Cancelled => {
                self.controls.end(touch.id);
                Gesture::None
            }
        };
        match gesture {
            Gesture::None => (),
            Gesture::Zoom(factor) => self.game.zoom_by(factor),
            Gesture::Orbit(angle) => self.game.orbit(angle),
            Gesture::Reset => {
                self.pause_motion();
                self.game.reset();
            }
        }
    }

    fn redraw(&mut self, window: &Arc<Window>) -> Result<()> {
        let size = window.inner_size();
        if self.occluded || size.width == 0 || size.height == 0 {
            return Ok(());
        }
        if self.view.is_none() {
            self.view = Some(View::new(window.clone())?);
        }
        let view = self.view.as_mut().expect("active view");
        let now = Instant::now();
        let [x, z] = self.controls.steering;
        let elapsed = self
            .last
            .map_or(0., |t| now.duration_since(t).as_secs_f32());
        self.game.advance(elapsed, x, z);
        self.last = Some(now);
        match view.draw(window, &mut self.game)? {
            Draw::Presented => {
                self.failures = 0;
                if [x, z] != [0., 0.] && !self.game.docked() {
                    window.request_redraw();
                } else {
                    self.last = None;
                }
            }
            Draw::Wait => self.pause_motion(),
            state => {
                self.last = None;
                if matches!(state, Draw::Lost) {
                    self.view = None;
                }
                self.failures += 1;
                if self.failures > 12 {
                    return Err("Could not recover the mobile surface".into());
                }
                window.request_redraw();
            }
        }
        Ok(())
    }
}

impl ApplicationHandler for App {
    fn resumed(&mut self, events: &ActiveEventLoop) {
        if self.window.is_some() {
            return;
        }
        match events.create_window(Window::default_attributes().with_title("Tide3D")) {
            Ok(window) => {
                self.occluded = false;
                self.failures = 0;
                window.request_redraw();
                self.window = Some(Arc::new(window));
            }
            Err(e) => {
                eprintln!("Tide3D window error: {e}");
                events.exit();
            }
        }
    }

    fn suspended(&mut self, _: &ActiveEventLoop) {
        self.suspend();
    }

    fn exiting(&mut self, _: &ActiveEventLoop) {
        self.suspend();
    }

    fn window_event(&mut self, events: &ActiveEventLoop, id: WindowId, event: WindowEvent) {
        let Some(window) = self.window.as_ref().filter(|w| w.id() == id).cloned() else {
            return;
        };
        match event {
            WindowEvent::CloseRequested => events.exit(),
            WindowEvent::Destroyed => self.suspend(),
            WindowEvent::Focused(false) => self.pause_motion(),
            WindowEvent::Focused(true) => window.request_redraw(),
            WindowEvent::Occluded(hidden) => {
                self.occluded = hidden;
                if hidden {
                    self.pause_motion()
                } else {
                    window.request_redraw()
                }
            }
            WindowEvent::Resized(_) | WindowEvent::ScaleFactorChanged { .. } => {
                self.pause_motion();
                if let Some(view) = &mut self.view {
                    view.configured = false;
                }
                window.request_redraw();
            }
            WindowEvent::Touch(touch) if !self.occluded => {
                let size = window.inner_size();
                self.touch(touch, [size.width as f32, size.height as f32]);
                window.request_redraw();
            }
            WindowEvent::RedrawRequested => {
                if let Err(e) = self.redraw(&window) {
                    eprintln!("Tide3D GPU error: {e}");
                    self.suspend();
                    events.exit();
                }
            }
            _ => (),
        }
    }
}

pub fn run(event_loop: std::result::Result<EventLoop<()>, winit::error::EventLoopError>) {
    let mut app = App {
        window: None,
        view: None,
        game: if cfg!(feature = "mission") {
            Island::mission()
        } else {
            Island::new()
        },
        controls: Controls::default(),
        last: None,
        occluded: false,
        failures: 0,
    };
    if let Err(e) = event_loop.and_then(|ev| ev.run_app(&mut app)) {
        eprintln!("Tide3D event loop failed: {e}");
    }
}
