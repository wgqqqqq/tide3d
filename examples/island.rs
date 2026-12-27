//! Run with cargo run --example island. The host owns the window and frame clock.
mod common;
#[path = "common/game.rs"]
mod game;
#[path = "common/reef.rs"]
mod reef;
use game::Island;
use std::{collections::HashSet, sync::Arc, time::Instant};
use tide3d::{Frame, Instance, Renderer, Vec3};
use wgpu::{self as gpu, CurrentSurfaceTexture as SurfaceFrame};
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
    Smoke,
    Replay,
    Reef,
    ReefSmoke,
}
impl Mode {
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

struct Desktop {
    window: Arc<Window>,
    surface: gpu::Surface<'static>,
    config: gpu::SurfaceConfiguration,
    device: gpu::Device,
    queue: gpu::Queue,
    renderer: Content,
}
impl Desktop {
    fn new(window: Arc<Window>, fish: bool) -> Result<Self> {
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
        let renderer = if fish {
            Content::Fish(Box::new(reef::Reef::new(
                &device,
                &queue,
                include_bytes!("data/reef.glb"),
            )?))
        } else {
            Content::Island(Box::new(Renderer::with_finish(&device, common::FINISH)))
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

    fn draw(&mut self, world: &mut Island, playback: &Playback) -> Result<Option<usize>> {
        let size = self.window.inner_size();
        if size.width == 0 || size.height == 0 {
            return Ok(None);
        }
        let (output, reconfigure) = match self.surface.get_current_texture() {
            SurfaceFrame::Success(frame) => (frame, false),
            SurfaceFrame::Suboptimal(frame) => (frame, true),
            SurfaceFrame::Outdated => {
                self.resize();
                return Ok(None);
            }
            SurfaceFrame::Lost => {
                *self = Self::new(
                    self.window.clone(),
                    matches!(self.renderer, Content::Fish(_)),
                )?;
                self.window.request_redraw();
                return Ok(None);
            }
            SurfaceFrame::Timeout => {
                self.window.request_redraw();
                return Ok(None);
            }
            SurfaceFrame::Occluded => return Ok(None),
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
                let t = playback.time.rem_euclid(view.model.duration());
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
        Ok(Some(uploaded))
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
                if matches!(self.mode, Mode::Live | Mode::Reef) && self.input.dragging =>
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
                if matches!(self.mode, Mode::Live | Mode::Reef) =>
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
                if matches!(self.mode, Mode::Live | Mode::Reef) =>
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
                                host.window.set_title(TITLE);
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
                if self.mode == Mode::Live {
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
                if !was_docked && self.world.docked() {
                    host.window
                        .set_title("Tide3D   /   Docked!     ·     R to sail again");
                }
                if let Some(uploaded) = host.draw(&mut self.world, &self.playback)? {
                    self.frames += 1;
                    match self.mode {
                        Mode::Reef | Mode::ReefSmoke => {
                            if self.mode == Mode::ReefSmoke && self.frames == 16 {
                                host.device.poll(gpu::PollType::wait_indefinitely())?;
                                println!("Presented 16 animated GLB frames.");
                                event_loop.exit();
                            } else if !self.playback.paused {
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
                        Mode::Live => {
                            if direction != Vec3::ZERO && !self.world.docked() {
                                host.window.request_redraw();
                            }
                        }
                    }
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
        let create = || -> Result<Desktop> {
            let window = event_loop.create_window(
                Window::default_attributes()
                    .with_title(if self.mode.reef(){"Tide3D   /   Saffron     ·     Space to pause     ·     Drag to orbit     ·     R to reset"}else{TITLE})
                    .with_inner_size(LogicalSize::new(1040., 650.)),
            )?;
            Desktop::new(Arc::new(window), self.mode.reef())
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
    fn suspended(&mut self, _: &ActiveEventLoop) {
        self.desktop = None;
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
    let mode = match std::env::args().nth(1).as_deref() {
        Some("--smoke") => Mode::Smoke,
        Some("--replay") => Mode::Replay,
        Some("--reef") => Mode::Reef,
        Some("--reef-smoke") => Mode::ReefSmoke,
        None => Mode::Live,
        Some(arg) => {
            return Err(format!(
                "unknown option {arg}, use --smoke, --replay, --reef or --reef-smoke"
            )
            .into());
        }
    };
    let world = Island::new();
    let mut app = App {
        desktop: None,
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
    if app.mode == Mode::Replay && app.frames != 157 {
        return Err("replay ended before presenting the final frame".into());
    }
    Ok(())
}
