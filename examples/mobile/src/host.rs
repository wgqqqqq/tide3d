use crate::session::{Renderer, Session};
use std::{
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::Instant,
};
use tide3d::{
    Frame,
    wgpu::{self as gpu, CurrentSurfaceTexture as Image},
};
use winit::{
    application::ApplicationHandler,
    dpi::PhysicalSize,
    event::WindowEvent,
    event_loop::{ActiveEventLoop, EventLoop},
    window::{Window, WindowId},
};

#[cfg(target_os = "android")]
const BACKEND: gpu::Backends = gpu::Backends::VULKAN;
#[cfg(target_os = "ios")]
const BACKEND: gpu::Backends = gpu::Backends::METAL;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

// winit 0.30 reports the safe area as inner_size on iOS, but emits
// locationInView(None) for touches. The Metal layer fills the entire UIWindow.
// Use the same physical rectangle for the drawable and normalized input.
fn surface_size(window: &Window) -> PhysicalSize<u32> {
    #[cfg(target_os = "ios")]
    {
        window.outer_size()
    }
    #[cfg(target_os = "android")]
    {
        window.inner_size()
    }
}

enum Draw {
    #[cfg(any(feature = "compare", feature = "js", feature = "packet"))]
    Measuring,
    Presented,
    Retry,
    Wait,
    Lost,
}

#[cfg(target_os = "android")]
fn emulator_build() -> bool {
    option_env!("TIDE_ANDROID_EMULATOR") == Some("1")
}

struct View {
    #[cfg(target_os = "android")]
    emulator: Option<std::rc::Rc<crate::emulator::Timeline>>,
    surface: gpu::Surface<'static>,
    config: gpu::SurfaceConfiguration,
    device: gpu::Device,
    queue: gpu::Queue,
    renderer: Renderer,
    configured: bool,
    presented: bool,
    lost: Arc<AtomicBool>,
}

impl View {
    fn new(window: Arc<Window>, _session: &mut Session) -> Result<Self> {
        let instance = gpu::Instance::new(gpu::InstanceDescriptor {
            backends: BACKEND,
            // Some gfxstream emulator images return 0.0.0.0 for Vulkan driver
            // conformance. Only allow them in explicitly opted-in test APKs.
            #[cfg(target_os = "android")]
            flags: if emulator_build() {
                gpu::InstanceFlags::default()
                    | gpu::InstanceFlags::ALLOW_UNDERLYING_NONCOMPLIANT_ADAPTER
            } else {
                gpu::InstanceFlags::default()
            },
            ..gpu::InstanceDescriptor::new_without_display_handle()
        });
        #[cfg(all(target_os = "ios", feature = "js", not(feature = "compare")))]
        let surface = _session.surface(&instance, window)?;
        #[cfg(not(all(target_os = "ios", feature = "js", not(feature = "compare"))))]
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
        let available = adapter.limits();
        let mut required_limits = gpu::Limits::downlevel_defaults()
            .using_resolution(available.clone())
            .using_alignment(available.clone());
        // Character palettes bind six storage buffers and one uniform. Keep
        // the lower inter-stage variable limit for the iOS simulator.
        let palettes = available.max_storage_buffers_per_shader_stage >= 6
            && available.max_buffers_and_acceleration_structures_per_shader_stage >= 7;
        if cfg!(feature = "aurora") || (cfg!(feature = "compare") && palettes) {
            if !palettes {
                return Err(
                    "Aurora needs six storage buffers and one uniform per shader stage".into(),
                );
            }
            required_limits.max_storage_buffers_per_shader_stage = 6;
            required_limits.max_buffers_and_acceleration_structures_per_shader_stage =
                required_limits
                    .max_buffers_and_acceleration_structures_per_shader_stage
                    .max(7);
        }
        let descriptor = gpu::DeviceDescriptor {
            required_features: tide3d::driven::optional_features(&adapter),
            required_limits,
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
        let renderer = Session::renderer(&device);
        Ok(Self {
            #[cfg(target_os = "android")]
            emulator: if emulator_build() && info.name.contains("GFXStream") {
                Some(std::rc::Rc::new(crate::emulator::Timeline::new(
                    &device, &queue,
                )?))
            } else {
                None
            },
            surface,
            config,
            device,
            queue,
            renderer,
            configured: false,
            presented: false,
            lost,
        })
    }

    fn draw(
        &mut self,
        window: &Window,
        size: PhysicalSize<u32>,
        session: &mut Session,
    ) -> Result<Draw> {
        #[cfg(all(target_os = "android", feature = "js"))]
        if let Some(timeline) = self.emulator.clone() {
            return tide3d_js::with_offscreen_stage(
                move || timeline.stage(),
                || self.draw_frame(window, size, session),
            );
        }
        self.draw_frame(window, size, session)
    }

    fn draw_frame(
        &mut self,
        window: &Window,
        size: PhysicalSize<u32>,
        session: &mut Session,
    ) -> Result<Draw> {
        if self.lost.load(Ordering::Acquire) {
            return Ok(Draw::Lost);
        }
        if !self.configured || (size.width, size.height) != (self.config.width, self.config.height)
        {
            self.config.width = size.width;
            self.config.height = size.height;
            self.surface.configure(&self.device, &self.config);
            self.configured = true;
        }
        #[cfg(any(feature = "compare", feature = "js", feature = "packet"))]
        if session.measure(&self.device, &self.queue, || {
            #[cfg(target_os = "android")]
            if let Some(t) = &self.emulator {
                t.stage();
            }
        })? {
            // A ticketed JS probe has already written its last result. Only
            // a multi-pass comparison needs to wake again without a present.
            return Ok(if cfg!(feature = "compare") {
                Draw::Measuring
            } else {
                Draw::Wait
            });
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
        let target = image.texture.create_view(&Default::default());
        let mut encoder = self.device.create_command_encoder(&Default::default());
        #[cfg(target_os = "android")]
        if let Some(t) = &self.emulator {
            t.stage();
        }
        session.draw(
            &mut self.renderer,
            Frame {
                device: &self.device,
                queue: &self.queue,
                target: &target,
                format: self.config.format,
                size: (size.width, size.height),
                encoder: &mut encoder,
            },
        )?;
        #[cfg(target_os = "android")]
        if let Some(t) = &self.emulator {
            t.stage();
        }
        self.queue.submit([encoder.finish()]);
        window.pre_present_notify();
        // wgpu may submit a separate texture transition at presentation.
        #[cfg(target_os = "android")]
        if let Some(t) = &self.emulator {
            t.stage();
        }
        self.queue.present(image);
        if !self.presented {
            self.presented = true;
            eprintln!("Tide3D presented {}x{}", size.width, size.height);
        }
        Ok(Draw::Presented)
    }
}

struct App {
    // Surface and GPU handles are released together while the CPU game survives.
    view: Option<View>,
    window: Option<Arc<Window>>,
    session: Session,
    start: Instant,
    focused: bool,
    occluded: bool,
    failures: u32,
}

impl App {
    // Inactive windows receive no redraws. Notify a live JS game before
    // suspending the surface so it can stop its audio and release input now.
    fn blur_game(&mut self) {
        #[cfg(all(feature = "js", not(feature = "compare")))]
        if self.focused
            && !self.occluded
            && let Err(e) = self.session.blur(self.view.as_ref().map(|v| &v.renderer))
        {
            eprintln!("Tide3D JS blur error: {e}");
        }
    }

    fn suspend(&mut self) {
        self.blur_game();
        self.session.suspend();
        self.view = None;
        self.window = None;
    }

    fn redraw(&mut self, window: &Arc<Window>, events: &ActiveEventLoop) -> Result<()> {
        // UIKit coalesces redraws requested inside the current draw callback.
        // Wake the next iteration and request a frame from new_events instead.
        let next_frame = || {
            #[cfg(target_os = "ios")]
            events.set_control_flow(winit::event_loop::ControlFlow::Poll);
            #[cfg(target_os = "android")]
            {
                let _ = events;
                window.request_redraw();
            }
        };
        if !self.focused || self.occluded {
            return Ok(());
        }
        // Use one physical size for the session, swapchain and final frame.
        let size = surface_size(window);
        if size.width == 0 || size.height == 0 {
            return Ok(());
        }
        if self.view.is_none() {
            self.view = Some(View::new(window.clone(), &mut self.session)?);
        }
        let view = self.view.as_mut().expect("active view");
        self.session.resize(size.width, size.height);
        let animate = self.session.advance(self.start.elapsed().as_secs_f64());
        match view.draw(window, size, &mut self.session)? {
            Draw::Presented => {
                self.failures = 0;
                #[cfg(all(feature = "js", not(feature = "compare")))]
                let animate = animate && self.session.presented(&view.renderer)?;
                if animate {
                    next_frame();
                }
            }
            #[cfg(any(feature = "compare", feature = "js", feature = "packet"))]
            Draw::Measuring => next_frame(),
            Draw::Wait => self.session.reset(),
            state => {
                if matches!(state, Draw::Lost) {
                    self.session.reset();
                    self.view = None;
                }
                self.failures += 1;
                if self.failures > 12 {
                    return Err("Could not recover the mobile surface".into());
                }
                next_frame();
            }
        }
        Ok(())
    }
}

impl ApplicationHandler for App {
    #[cfg(target_os = "ios")]
    fn new_events(&mut self, events: &ActiveEventLoop, _: winit::event::StartCause) {
        use winit::event_loop::ControlFlow;
        if events.control_flow() == ControlFlow::Poll {
            events.set_control_flow(ControlFlow::Wait);
            if let Some(window) = &self.window {
                window.request_redraw();
            }
        }
    }

    fn resumed(&mut self, events: &ActiveEventLoop) {
        if self.window.is_some() {
            return;
        }
        match events.create_window(Window::default_attributes().with_title("Tide3D")) {
            Ok(window) => {
                self.occluded = false;
                self.focused = true;
                self.session.resume();
                let size = surface_size(&window);
                self.session.resize(size.width, size.height);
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
            WindowEvent::Focused(focused) => {
                if !focused {
                    self.blur_game();
                }
                self.focused = focused;
                self.session.focus(focused);
                if focused {
                    window.request_redraw();
                }
            }
            WindowEvent::Occluded(hidden) => {
                if hidden {
                    self.blur_game();
                }
                self.occluded = hidden;
                self.session.visible(!hidden);
                if !hidden {
                    window.request_redraw();
                }
            }
            WindowEvent::Resized(_) | WindowEvent::ScaleFactorChanged { .. } => {
                let size = surface_size(&window);
                self.session.resize(size.width, size.height);
                if let Some(view) = &mut self.view {
                    view.configured = false;
                }
                window.request_redraw();
            }
            WindowEvent::Touch(touch) if self.focused && !self.occluded => {
                let size = surface_size(&window);
                self.session.resize(size.width, size.height);
                self.session.touch(touch);
                window.request_redraw();
            }
            WindowEvent::RedrawRequested => {
                if let Err(e) = self.redraw(&window, events) {
                    eprintln!("Tide3D GPU error: {e}");
                    self.suspend();
                    events.exit();
                }
            }
            _ => (),
        }
    }
}

pub fn run(
    event_loop: std::result::Result<EventLoop<()>, winit::error::EventLoopError>,
    session: std::result::Result<Session, String>,
) {
    let mut app = App {
        window: None,
        view: None,
        session: match session {
            Ok(session) => session,
            Err(e) => {
                eprintln!("Tide3D game error: {e}");
                return;
            }
        },
        start: Instant::now(),
        focused: true,
        occluded: false,
        failures: 0,
    };
    if let Err(e) = event_loop.and_then(|ev| ev.run_app(&mut app)) {
        eprintln!("Tide3D event loop failed: {e}");
    }
}
