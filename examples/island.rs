//! Run with cargo run --example island. The host owns the window and frame clock.
mod common;
#[path = "common/game.rs"]
mod game;
#[path = "common/reef.rs"]
mod reef;
use game::Island;
use std::{
    collections::HashSet,
    sync::{Arc, mpsc::TrySendError},
    time::{Duration, Instant},
};
use tide3d::{Frame, Instance, Renderer, Vec3};
use tide3d_assets::{DecodeQueue, FileLoader, Handle, Request};
use tide3d_gltf::Model;
use wgpu::{self as gpu, CurrentSurfaceTexture as SurfaceFrame};
use winit::event_loop::ControlFlow;
use winit::{
    application::ApplicationHandler,
    dpi::LogicalSize,
    event::{ElementState, MouseButton, MouseScrollDelta, WindowEvent},
    event_loop::{ActiveEventLoop, EventLoop},
    keyboard::{KeyCode, PhysicalKey},
    window::{Window, WindowId},
};
type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const TITLE: &str = "Tide3D   /   Lighthouse Island     ·     WASD to dock     ·     Drag to orbit     ·     R to reset";

#[derive(Clone, Copy, PartialEq, Eq)]
enum Mode {
    Live,
    Mission,
    MissionReplay,
    Smoke,
    Replay,
    Reef,
    ReefSmoke,
}
impl Mode {
    fn mission(self) -> bool {
        matches!(self, Self::Mission | Self::MissionReplay)
    }
    fn title(self, collected: u32) -> String {
        if self.mission() {
            let action = if collected < 3 {
                "Collect the buoys"
            } else {
                "Return to the pier"
            };
            format!(
                "Tide3D   /   {action}   {collected} / 3     ·     WASD to sail     ·     R to reset"
            )
        } else if self.reef() {
            "Tide3D   /   Saffron     ·     Space to pause     ·     Drag to orbit     ·     R to reset".into()
        } else {
            TITLE.into()
        }
    }
    fn reef(self) -> bool {
        matches!(self, Self::Reef | Self::ReefSmoke)
    }
}

enum Content {
    Island(Box<Renderer>),
    Fish(Box<reef::Reef>),
}

struct Playback {
    time: f32,
    yaw: f32,
    zoom: f32,
    paused: bool,
}
impl Default for Playback {
    fn default() -> Self {
        Self {
            time: 0.,
            yaw: -0.32,
            zoom: 1.,
            paused: false,
        }
    }
}

struct Watch {
    // The cache tracks the accepted version. The mutable model belongs to the view.
    files: FileLoader<()>,
    handle: Handle<()>,
    jobs: DecodeQueue<(), Vec<u8>, Model>,
    pending: Option<(Request<()>, Vec<u8>)>,
    deadline: Instant,
    previous_error: Option<String>,
}
impl Watch {
    fn new(path: std::ffi::OsString) -> Result<Self> {
        let mut files = FileLoader::new();
        let handle = files.watch(path);
        Ok(Self {
            files,
            handle,
            jobs: DecodeQueue::staged(2, |bytes: Vec<u8>| Model::from_glb(&bytes))?,
            pending: None,
            deadline: Instant::now(),
            previous_error: None,
        })
    }
    fn poll(&mut self, host: &mut Desktop, playback: &mut Playback) {
        let Content::Fish(view) = &mut host.renderer else {
            return;
        };
        // Notice newer edits before checking the worker, including I/O failures.
        // Only the latest waiting edit of this single watched file needs a slot.
        self.files
            .poll_reads(|_, ticket, bytes| self.pending = Some((ticket, bytes)));
        let mut candidate = None;
        let changed = self.jobs.poll_with(1, |model| {
            candidate = Some(reef::Reef::from_model(&host.device, &host.queue, model)?);
            Ok(())
        });
        if changed > 0 {
            *view.as_mut() = candidate.expect("published GLB has GPU resources");
            playback.time = 0.;
            println!(
                "Loaded GLB version {} (GPU skinning: {})",
                self.handle.version(),
                view.gpu_skinning()
            );
        }
        if let Some((ticket, bytes)) = self.pending.take()
            && ticket.is_current()
        {
            match self.jobs.submit(ticket, bytes) {
                Ok(()) => {}
                Err(TrySendError::Full(job)) => self.pending = Some(job),
                Err(TrySendError::Disconnected((ticket, _))) => {
                    ticket.complete(Err("GLB decoder disconnected".into()));
                }
            }
        }
        let error = self.handle.error();
        if let Some(e) = &error
            && self.previous_error != error
        {
            eprintln!("Keeping the last working model ({e})");
        }
        self.previous_error = error;
        let delay = if self.handle.loading() { 16 } else { 250 };
        self.deadline = Instant::now() + Duration::from_millis(delay);
    }
}

enum Draw {
    Presented(usize),
    Retry,
    Lost,
}
struct Desktop {
    window: Arc<Window>,
    surface: gpu::Surface<'static>,
    config: gpu::SurfaceConfiguration,
    device: gpu::Device,
    queue: gpu::Queue,
    renderer: Content,
}
impl Desktop {
    fn new(window: Arc<Window>, mode: Mode, source: Option<Model>) -> Result<Self> {
        let instance = gpu::Instance::default();
        let surface = instance.create_surface(window.clone())?;
        let adapter = pollster::block_on(instance.request_adapter(&gpu::RequestAdapterOptions {
            compatible_surface: Some(&surface),
            ..Default::default()
        }))?;
        let (device, queue) = pollster::block_on(adapter.request_device(&Default::default()))?;
        let size = window.inner_size();
        let mut config = surface
            .get_default_config(&adapter, size.width.max(1), size.height.max(1))
            .ok_or("unsupported surface")?;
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
            .ok_or("an 8-bit unorm surface is required")?;
        surface.configure(&device, &config);
        let info = adapter.get_info();
        println!(
            "Tide3D / {} / {:?} / {:?}",
            info.name, info.backend, config.format
        );
        let renderer = if mode.reef() {
            let view = match source {
                Some(model) => reef::Reef::from_model(&device, &queue, model)?,
                None => reef::Reef::with_gpu(&device, &queue, include_bytes!("data/reef.glb"))?,
            };
            println!("GPU skinning: {}", view.gpu_skinning());
            Content::Fish(Box::new(view))
        } else {
            let mut renderer = Renderer::with_finish(&device, common::FINISH);
            if mode == Mode::MissionReplay
                || std::env::var("TIDE_GPU_CULLING").as_deref() == Ok("1")
            {
                renderer.set_gpu_culling(&device, true);
                println!("GPU culling: {}", renderer.gpu_culling());
            }
            Content::Island(Box::new(renderer))
        };
        Ok(Self {
            window,
            surface,
            config,
            device,
            queue,
            renderer,
        })
    }

    // Rebuild GPU objects from the last accepted model on resume or loss.
    // The watched path may have since become unreadable or invalid.
    fn into_model(self) -> Option<Model> {
        match self.renderer {
            Content::Fish(view) => Some(view.model),
            Content::Island(_) => None,
        }
    }

    fn resize(&mut self) {
        let size = self.window.inner_size();
        if size.width == 0 || size.height == 0 {
            return;
        }
        self.config.width = size.width;
        self.config.height = size.height;
        self.surface.configure(&self.device, &self.config);
        self.window.request_redraw();
    }

    fn draw(&mut self, world: &mut Island, playback: &Playback) -> Result<Draw> {
        let size = self.window.inner_size();
        if size.width == 0 || size.height == 0 {
            return Ok(Draw::Retry);
        }
        let (output, reconfigure) = match self.surface.get_current_texture() {
            SurfaceFrame::Success(frame) => (frame, false),
            SurfaceFrame::Suboptimal(frame) => (frame, true),
            SurfaceFrame::Outdated => {
                self.resize();
                return Ok(Draw::Retry);
            }
            SurfaceFrame::Lost => return Ok(Draw::Lost),
            SurfaceFrame::Timeout => {
                self.window.request_redraw();
                return Ok(Draw::Retry);
            }
            SurfaceFrame::Occluded => return Ok(Draw::Retry),
            SurfaceFrame::Validation => return Err("surface validation failed".into()),
        };
        let target = output.texture.create_view(&Default::default());
        let mut encoder = self.device.create_command_encoder(&Default::default());
        let frame = Frame {
            device: &self.device,
            queue: &self.queue,
            target: &target,
            format: self.config.format,
            size: (self.config.width, self.config.height),
            encoder: &mut encoder,
        };
        let uploaded = match &mut self.renderer {
            Content::Island(renderer) => {
                let uploaded = renderer.sync(&self.device, &self.queue, world.instances());
                renderer.draw(frame, &world.camera());
                uploaded
            }
            Content::Fish(view) => {
                let duration = view.model.duration();
                let t = if duration > 0. {
                    playback.time.rem_euclid(duration)
                } else {
                    0.
                };
                view.draw(frame, t, playback.yaw, 0.12, playback.zoom)?;
                0
            }
        };
        self.queue.submit([encoder.finish()]);
        self.window.pre_present_notify();
        self.queue.present(output);
        if reconfigure {
            self.resize();
        }
        Ok(Draw::Presented(uploaded))
    }
}

#[derive(Default)]
struct Input {
    keys: HashSet<KeyCode>,
    dragging: bool,
    last_x: Option<f64>,
}
impl Input {
    fn direction(&self) -> Vec3 {
        use KeyCode::*;
        let pressed = |a, b| {
            if self.keys.contains(&a) || self.keys.contains(&b) {
                1.
            } else {
                0.
            }
        };
        Vec3::new(
            pressed(KeyD, ArrowRight) - pressed(KeyA, ArrowLeft),
            0.,
            pressed(KeyS, ArrowDown) - pressed(KeyW, ArrowUp),
        )
    }
}

struct App {
    desktop: Option<Desktop>,
    suspended_model: Option<Model>,
    watch: Option<Watch>,
    pickups: Vec<u32>,
    world: Island,
    playback: Playback,
    input: Input,
    last: Instant,
    mode: Mode,
    replay_finished: bool,
    frames: u32,
    error: Option<String>,
}

impl App {
    fn event(&mut self, event_loop: &ActiveEventLoop, event: WindowEvent) -> Result<()> {
        let Some(host) = self.desktop.as_mut() else {
            return Ok(());
        };
        match event {
            WindowEvent::CloseRequested => event_loop.exit(),
            WindowEvent::Resized(_) => host.resize(),
            WindowEvent::Occluded(false) => host.window.request_redraw(),
            WindowEvent::Focused(false) => {
                self.input = Input::default();
                self.world.advance(0., 0., 0.);
            }
            WindowEvent::MouseInput {
                button: MouseButton::Left,
                state,
                ..
            } => {
                self.input.dragging = state == ElementState::Pressed;
                self.input.last_x = None;
            }
            WindowEvent::CursorMoved { position, .. }
                if matches!(self.mode, Mode::Live | Mode::Mission | Mode::Reef)
                    && self.input.dragging =>
            {
                if let Some(previous) = self.input.last_x.replace(position.x) {
                    let delta = (previous - position.x) as f32 * 0.005;
                    if self.mode.reef() {
                        self.playback.yaw += delta;
                    } else {
                        self.world.orbit(delta);
                    }
                    host.window.request_redraw();
                }
            }
            WindowEvent::MouseWheel { delta, .. }
                if matches!(self.mode, Mode::Live | Mode::Mission | Mode::Reef) =>
            {
                let steps = match delta {
                    MouseScrollDelta::LineDelta(_, y) => y,
                    MouseScrollDelta::PixelDelta(p) => p.y as f32 * 0.02,
                };
                let factor = (steps * 0.1).exp();
                if self.mode.reef() {
                    self.playback.zoom = (self.playback.zoom * factor).clamp(0.65, 1.85);
                } else {
                    self.world.zoom_by(factor);
                }
                host.window.request_redraw();
            }
            WindowEvent::KeyboardInput { event, .. }
                if matches!(self.mode, Mode::Live | Mode::Mission | Mode::Reef) =>
            {
                if let PhysicalKey::Code(key) = event.physical_key {
                    if self.mode.reef() {
                        if event.state == ElementState::Pressed && !event.repeat {
                            match key {
                                KeyCode::Escape => event_loop.exit(),
                                KeyCode::Space => self.playback.paused = !self.playback.paused,
                                KeyCode::KeyR => self.playback = Playback::default(),
                                _ => return Ok(()),
                            }
                            self.last = Instant::now();
                            host.window.request_redraw();
                        }
                        return Ok(());
                    }
                    if event.state == ElementState::Pressed {
                        match key {
                            KeyCode::Escape => event_loop.exit(),
                            KeyCode::KeyR => {
                                self.world.reset();
                                host.window.set_title(&self.mode.title(0));
                                self.input = Input::default();
                            }
                            _ => {
                                if self.input.direction() == Vec3::ZERO {
                                    self.last = Instant::now();
                                }
                                self.input.keys.insert(key);
                            }
                        }
                    } else {
                        self.input.keys.remove(&key);
                    }
                    host.window.request_redraw();
                }
            }
            WindowEvent::RedrawRequested => {
                let now = Instant::now();
                let direction = self.input.direction();
                let was_docked = self.world.docked();
                if let Some(watch) = &mut self.watch
                    && now >= watch.deadline
                {
                    watch.poll(host, &mut self.playback);
                }
                let previous = self.world.collected();
                if matches!(self.mode, Mode::Live | Mode::Mission) {
                    self.world.advance(
                        now.duration_since(self.last).as_secs_f32(),
                        direction.x,
                        direction.z,
                    );
                }
                if self.mode.reef() && !self.playback.paused && self.frames > 0 {
                    self.playback.time += if self.mode == Mode::ReefSmoke {
                        1. / 30.
                    } else {
                        now.duration_since(self.last).as_secs_f32().min(0.1)
                    };
                }
                self.last = now;
                let draw = host.draw(&mut self.world, &self.playback)?;
                if matches!(draw, Draw::Lost) {
                    let window = host.window.clone();
                    let source = self.desktop.take().and_then(Desktop::into_model);
                    let replacement = Desktop::new(window, self.mode, source)?;
                    replacement.window.request_redraw();
                    self.desktop = Some(replacement);
                    return Ok(());
                }
                if let Draw::Presented(uploaded) = draw {
                    self.frames += 1;
                    match self.mode {
                        Mode::Reef | Mode::ReefSmoke => {
                            if self.mode == Mode::ReefSmoke && self.frames == 16 {
                                host.device.poll(gpu::PollType::wait_indefinitely())?;
                                println!("Presented 16 animated GLB frames.");
                                event_loop.exit();
                            } else if !self.playback.paused
                                && matches!(&host.renderer, Content::Fish(view) if view.model.duration() > 0.)
                            {
                                host.window.request_redraw();
                            }
                        }
                        Mode::Smoke => {
                            let expected = if self.frames == 1 { 898 } else { 47 };
                            assert_eq!(uploaded, expected * size_of::<Instance>());
                            if self.frames == 8 {
                                host.device.poll(gpu::PollType::wait_indefinitely())?;
                                println!(
                                    "Presented 8 frames. Moving the boat uploaded {uploaded} bytes per frame."
                                );
                                event_loop.exit();
                            } else {
                                self.world.advance(1. / 60., -1., 0.);
                                host.window.request_redraw();
                            }
                        }
                        Mode::MissionReplay => {
                            if self.replay_finished {
                                host.device.poll(gpu::PollType::wait_indefinitely())?;
                                assert!(self.world.docked());
                                assert_eq!(self.world.collected(), 3);
                                assert!(self.world.buoys().iter().all(Option::is_none));
                                assert_eq!(self.frames, self.world.mission_ticks() + 1);
                                println!(
                                    "TIDE3D_MISSION={{\"ticks\":{},\"pickups\":{:?},\"matrix\":{:?}}}",
                                    self.frames - 1,
                                    self.pickups,
                                    self.world.boat_matrix().map(f64::from)
                                );
                                event_loop.exit();
                            } else {
                                self.replay_finished = self.world.mission_frame(self.frames - 1);
                                if previous != self.world.collected() {
                                    self.pickups.push(self.frames);
                                }
                                host.window.request_redraw();
                            }
                        }
                        Mode::Replay => {
                            // Advance only after a successful presentation. A retry
                            // after a surface loss must not skip a simulation tick.
                            if self.replay_finished {
                                host.device.poll(gpu::PollType::wait_indefinitely())?;
                                let matrix = self.world.boat_matrix();
                                self.world.replay();
                                assert_eq!(self.world.boat_matrix(), matrix);
                                println!(
                                    "Presented {} frames including the initial pose.",
                                    self.frames
                                );
                                // Print exact f32 values as JS numbers for the parity check.
                                println!("TIDE3D_REPLAY={:?}", matrix.map(f64::from));
                                event_loop.exit();
                            } else {
                                self.replay_finished = self.world.replay_frame(self.frames - 1);
                                host.window.request_redraw();
                            }
                        }
                        Mode::Live | Mode::Mission => {
                            if direction != Vec3::ZERO && !self.world.docked() {
                                host.window.request_redraw();
                            }
                        }
                    }
                }
                if !was_docked && self.world.docked() {
                    host.window
                        .set_title("Tide3D   /   Docked!     ·     R to sail again");
                } else if previous != self.world.collected() {
                    host.window
                        .set_title(&self.mode.title(self.world.collected()));
                }
            }
            _ => {}
        }
        Ok(())
    }
}
impl ApplicationHandler for App {
    fn resumed(&mut self, event_loop: &ActiveEventLoop) {
        if self.desktop.is_some() {
            return;
        }
        let mut create = || -> Result<Desktop> {
            let window = event_loop.create_window(
                Window::default_attributes()
                    .with_title(self.mode.title(self.world.collected()))
                    .with_inner_size(LogicalSize::new(1040., 650.)),
            )?;
            Desktop::new(Arc::new(window), self.mode, self.suspended_model.take())
        };
        match create() {
            Ok(host) => {
                host.window.request_redraw();
                self.desktop = Some(host);
            }
            Err(e) => {
                self.error = Some(e.to_string());
                event_loop.exit();
            }
        }
    }
    fn about_to_wait(&mut self, event_loop: &ActiveEventLoop) {
        if let (Some(watch), Some(host)) = (&self.watch, &self.desktop) {
            if Instant::now() >= watch.deadline {
                event_loop.set_control_flow(ControlFlow::Wait);
                host.window.request_redraw();
            } else {
                event_loop.set_control_flow(ControlFlow::WaitUntil(watch.deadline));
            }
        }
    }
    fn suspended(&mut self, event_loop: &ActiveEventLoop) {
        event_loop.set_control_flow(ControlFlow::Wait);
        if let Some(host) = self.desktop.take() {
            self.suspended_model = host.into_model();
        }
        self.input = Input::default();
    }
    fn window_event(&mut self, event_loop: &ActiveEventLoop, _: WindowId, event: WindowEvent) {
        if let Err(e) = self.event(event_loop, event) {
            self.error = Some(e.to_string());
            event_loop.exit();
        }
    }
}
fn main() -> Result<()> {
    let mut watch = None;
    let mut args = std::env::args_os().skip(1);
    let option = args.next();
    let mode = match option.as_ref().map(|s| s.to_string_lossy()).as_deref() {
        Some("--mission") => Mode::Mission,
        Some("--mission-replay") => Mode::MissionReplay,
        Some("--watch-reef") => {
            watch = Some(Watch::new(args.next().ok_or("Expected GLB path")?)?);
            Mode::Reef
        }
        Some("--smoke") => Mode::Smoke,
        Some("--replay") => Mode::Replay,
        Some("--reef") => Mode::Reef,
        Some("--reef-smoke") => Mode::ReefSmoke,
        None => Mode::Live,
        Some(arg) => {
            return Err(format!(
                "unknown option {arg}, use --mission, --mission-replay, --smoke, --replay, --reef, --watch-reef PATH or --reef-smoke"
            )
            .into());
        }
    };
    if args.next().is_some() {
        return Err("Unexpected extra arguments".into());
    }
    let world = if mode.mission() {
        Island::mission()
    } else {
        Island::new()
    };
    let mut app = App {
        desktop: None,
        suspended_model: None,
        watch,
        pickups: Vec::new(),
        world,
        playback: Playback::default(),
        input: Input::default(),
        last: Instant::now(),
        mode,
        replay_finished: false,
        frames: 0,
        error: None,
    };
    EventLoop::new()?.run_app(&mut app)?;
    if let Some(e) = app.error {
        return Err(e.into());
    }
    if app.mode == Mode::ReefSmoke && app.frames != 16 {
        return Err("reef smoke ended early".into());
    }
    if app.mode == Mode::Smoke && app.frames != 8 {
        return Err("smoke run ended before eight frames".into());
    }
    if app.mode == Mode::MissionReplay && app.frames != app.world.mission_ticks() + 1 {
        return Err("mission replay ended before the last frame".into());
    }
    if app.mode == Mode::Replay && app.frames != 157 {
        return Err("replay ended before presenting the final frame".into());
    }
    Ok(())
}
