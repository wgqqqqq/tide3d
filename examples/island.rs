//! Run with cargo run --example island. The host owns the window and frame clock.
mod common;
use std::{collections::HashSet, sync::Arc, time::Instant};
use tide3d::{Frame, Instance, Mat4, NodeId, Quat, Renderer, Scene, Vec3};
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
const DELTA: f32 = 1. / 60.;

struct Island {
    scene: Scene,
    boat: NodeId,
    start: Mat4,
    position: Vec3,
    yaw: f32,
    zoom: f32,
    docked: bool,
}

impl Island {
    fn new() -> Self {
        let scene = common::island();
        let boat = scene.find("Sailboat").expect("Sailboat group");
        let start = scene.local(boat);
        Self {
            scene,
            boat,
            start,
            position: start.w_axis.truncate(),
            yaw: 0.,
            zoom: 1.,
            docked: false,
        }
    }
    fn reset(&mut self) {
        self.scene.set_local(self.boat, self.start);
        self.position = self.start.w_axis.truncate();
        self.yaw = 0.;
        self.zoom = 1.;
        self.docked = false;
    }
    /// Screen-relative motion on the sea plane. The island has an approximate
    /// elliptical boundary. Small offshore rocks are decorative in this demo.
    fn tick(&mut self, direction: Vec3) {
        if self.docked || direction == Vec3::ZERO {
            return;
        }
        let angle = self.yaw + 16_f32.atan2(28.);
        let velocity = Quat::from_rotation_y(angle) * direction.normalize();
        let mut next = self.position + velocity * (DELTA * 3.2);
        next.x = next.x.clamp(-7.5, 7.5);
        next.z = next.z.clamp(-6.5, 7.25);
        let radius = ((next.x + 0.75) / 5.9).powi(2) + ((next.z + 0.85) / 4.65).powi(2);
        if radius < 1. {
            return;
        }
        let mut heading = (-velocity.z).atan2(velocity.x);
        if (next.x + 1.8).hypot(next.z - 6.1) < 2.05 {
            self.docked = true;
            next = Vec3::new(-0.42, 0.03, 5.92);
            heading = std::f32::consts::FRAC_PI_2;
        }
        self.position = next;
        self.scene.set_local(
            self.boat,
            Mat4::from_rotation_translation(Quat::from_rotation_y(heading), next),
        );
    }
}

struct Desktop {
    window: Arc<Window>,
    surface: gpu::Surface<'static>,
    config: gpu::SurfaceConfiguration,
    device: gpu::Device,
    queue: gpu::Queue,
    renderer: Renderer,
}
impl Desktop {
    fn new(window: Arc<Window>) -> Result<Self> {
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
        let renderer = Renderer::with_finish(&device, common::FINISH);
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

    fn draw(&mut self, world: &mut Island) -> Result<Option<usize>> {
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
                *self = Self::new(self.window.clone())?;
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
        let uploaded = self
            .renderer
            .sync(&self.device, &self.queue, world.scene.instances());
        let target = output.texture.create_view(&Default::default());
        let mut encoder = self.device.create_command_encoder(&Default::default());
        self.renderer.draw(
            Frame {
                device: &self.device,
                queue: &self.queue,
                target: &target,
                format: self.config.format,
                size: (self.config.width, self.config.height),
                encoder: &mut encoder,
            },
            &common::camera(world.yaw, world.zoom),
        );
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
    input: Input,
    last: Instant,
    remainder: f32,
    smoke: bool,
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
                self.remainder = 0.;
            }
            WindowEvent::MouseInput {
                button: MouseButton::Left,
                state,
                ..
            } => {
                self.input.dragging = state == ElementState::Pressed;
                self.input.last_x = None;
            }
            WindowEvent::CursorMoved { position, .. } if self.input.dragging => {
                if let Some(previous) = self.input.last_x.replace(position.x) {
                    self.world.yaw -= (position.x - previous) as f32 * 0.005;
                    host.window.request_redraw();
                }
            }
            WindowEvent::MouseWheel { delta, .. } => {
                let steps = match delta {
                    MouseScrollDelta::LineDelta(_, y) => y,
                    MouseScrollDelta::PixelDelta(p) => p.y as f32 * 0.02,
                };
                self.world.zoom = (self.world.zoom * (steps * 0.1).exp()).clamp(0.65, 2.2);
                host.window.request_redraw();
            }
            WindowEvent::KeyboardInput { event, .. } => {
                if let PhysicalKey::Code(key) = event.physical_key {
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
                let was_docked = self.world.docked;
                if self.smoke {
                    if self.frames > 0 {
                        self.world.tick(-Vec3::X);
                    }
                } else if direction != Vec3::ZERO {
                    self.remainder += now.duration_since(self.last).as_secs_f32().min(0.1);
                    while self.remainder >= DELTA {
                        self.world.tick(direction);
                        self.remainder -= DELTA;
                    }
                }
                self.last = now;
                if !was_docked && self.world.docked {
                    host.window
                        .set_title("Tide3D   /   Docked!     ·     R to sail again");
                }
                if let Some(uploaded) = host.draw(&mut self.world)? {
                    self.frames += 1;
                    if self.smoke {
                        let expected = if self.frames == 1 { 898 } else { 47 };
                        assert_eq!(uploaded, expected * size_of::<Instance>());
                        if self.frames == 8 {
                            host.device.poll(gpu::PollType::wait_indefinitely())?;
                            println!(
                                "Presented 8 frames. Moving the boat uploaded {uploaded} bytes per frame."
                            );
                            event_loop.exit();
                        } else {
                            host.window.request_redraw();
                        }
                    } else if direction != Vec3::ZERO && !self.world.docked {
                        host.window.request_redraw();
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
                    .with_title(TITLE)
                    .with_inner_size(LogicalSize::new(1040., 650.)),
            )?;
            Desktop::new(Arc::new(window))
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
    let mut app = App {
        desktop: None,
        world: Island::new(),
        input: Input::default(),
        last: Instant::now(),
        remainder: 0.,
        smoke: std::env::args().any(|a| a == "--smoke"),
        frames: 0,
        error: None,
    };
    EventLoop::new()?.run_app(&mut app)?;
    if let Some(e) = app.error {
        return Err(e.into());
    }
    if app.smoke && app.frames != 8 {
        return Err("smoke run ended before eight frames".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn dock_and_reset() {
        let mut island = Island::new();
        let original = island.scene.instances().to_vec();
        // Travel down-screen to open water, then steer towards the pier.
        let to_camera = Quat::from_rotation_y(-16_f32.atan2(28.));
        for _ in 0..65 {
            island.tick(to_camera * Vec3::Z);
        }
        for _ in 0..150 {
            island.tick(to_camera * (-Vec3::X));
        }
        assert!(island.docked);
        island.reset();
        assert!(!island.docked);
        assert_eq!(island.scene.instances(), original);
    }
}
