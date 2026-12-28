use super::*;
use crate::gameplay::Key as Button;
use std::time::Instant;
use winit::{
    application::ApplicationHandler,
    event::{ElementState, WindowEvent},
    event_loop::{ActiveEventLoop, EventLoop},
    keyboard::{Key, KeyCode, NamedKey, PhysicalKey},
    window::{Window, WindowId},
};

fn button(key: PhysicalKey) -> Option<Button> {
    let PhysicalKey::Code(code) = key else {
        return None;
    };
    Some(match code {
        KeyCode::KeyW => Button::KeyW,
        KeyCode::KeyA => Button::KeyA,
        KeyCode::KeyS => Button::KeyS,
        KeyCode::KeyD => Button::KeyD,
        KeyCode::KeyE => Button::KeyE,
        KeyCode::ArrowLeft => Button::ArrowLeft,
        KeyCode::ArrowRight => Button::ArrowRight,
        KeyCode::ArrowUp => Button::ArrowUp,
        KeyCode::ArrowDown => Button::ArrowDown,
        KeyCode::Space => Button::Space,
        KeyCode::Enter => Button::Enter,
        KeyCode::ShiftLeft => Button::ShiftLeft,
        KeyCode::ShiftRight => Button::ShiftRight,
        _ => return None,
    })
}

struct Desktop<F> {
    app: App,
    update: F,
    animated: bool,
    host: Option<(Arc<Window>, Surface)>,
    clock: Clock,
    start: Instant,
    result: AppResult,
    remaining: Option<u32>,
}

fn open(window: Arc<Window>) -> Result<Surface, String> {
    let instance = gpu::Instance::default();
    let surface = instance.create_surface(window).map_err(|e| e.to_string())?;
    pollster::block_on(Surface::open(&instance, surface))
}

impl<F: FnMut(&mut App, Time)> Desktop<F> {
    fn redraw(&mut self, event_loop: &ActiveEventLoop) -> AppResult {
        let Some((window, surface)) = &mut self.host else {
            return Ok(());
        };
        let size = window.inner_size();
        if size.width == 0 || size.height == 0 {
            self.clock.last = None;
            return Ok(());
        }
        let size = (size.width, size.height);
        let time = self.clock.tick(self.start.elapsed().as_secs_f64(), size);
        (self.update)(&mut self.app, time);
        self.app.input.end_frame();
        match surface.draw(&mut self.app, size)? {
            Outcome::Lost => {
                *surface = open(window.clone())?;
                window.request_redraw();
            }
            Outcome::Idle => self.clock.last = None,
            Outcome::Retry => window.request_redraw(),
            Outcome::Presented => {
                if let Some(n) = &mut self.remaining {
                    *n = n.saturating_sub(1);
                    if *n == 0 {
                        surface
                            .device
                            .poll(gpu::PollType::wait_indefinitely())
                            .map_err(|e| e.to_string())?;
                        if let Some(e) = surface.fault.get() {
                            return Err(e.clone());
                        }
                        let info = surface.device.adapter_info();
                        let stats = surface.renderer.stats();
                        println!(
                            "Tide3D / {} / {:?} / GPU driven {} / {} instances / {} batches / {} draws / {} instance bytes",
                            info.name,
                            info.backend,
                            surface.renderer.gpu_driven(),
                            stats.instances,
                            stats.batches,
                            stats.draw_calls,
                            surface.renderer.uploaded_bytes()
                        );
                        event_loop.exit();
                        return Ok(());
                    }
                }
                if self.animated || self.remaining.is_some() {
                    window.request_redraw();
                }
            }
        }
        Ok(())
    }
}

impl<F: FnMut(&mut App, Time)> ApplicationHandler for Desktop<F> {
    fn resumed(&mut self, event_loop: &ActiveEventLoop) {
        if self.host.is_some() {
            return;
        }
        let create = || -> Result<_, String> {
            let props = Window::default_attributes()
                .with_title(&self.app.title)
                .with_inner_size(winit::dpi::LogicalSize::new(1040., 650.));
            let window = Arc::new(event_loop.create_window(props).map_err(|e| e.to_string())?);
            let surface = open(window.clone())?;
            window.request_redraw();
            Ok((window, surface))
        };
        match create() {
            Ok(host) => self.host = Some(host),
            Err(e) => {
                self.result = Err(e);
                event_loop.exit();
            }
        }
    }
    fn suspended(&mut self, _: &ActiveEventLoop) {
        self.app.input.release_all();
        self.host = None;
        self.clock.last = None;
    }
    fn window_event(&mut self, event_loop: &ActiveEventLoop, id: WindowId, event: WindowEvent) {
        let Some((window, _)) = &self.host else {
            return;
        };
        if window.id() != id {
            return;
        }
        match event {
            WindowEvent::RedrawRequested => {
                if let Err(e) = self.redraw(event_loop) {
                    self.result = Err(e);
                    event_loop.exit();
                }
            }
            WindowEvent::CloseRequested => event_loop.exit(),
            WindowEvent::KeyboardInput { event, .. }
                if event.logical_key == Key::Named(NamedKey::Escape)
                    && event.state == ElementState::Pressed =>
            {
                event_loop.exit()
            }
            WindowEvent::KeyboardInput {
                event,
                is_synthetic,
                ..
            } => {
                let down = event.state == ElementState::Pressed;
                if !event.repeat
                    && !(down && is_synthetic)
                    && let Some(key) = button(event.physical_key)
                {
                    self.app.input.key(key, down);
                }
            }
            WindowEvent::Focused(false) | WindowEvent::Occluded(true) => {
                self.app.input.release_all();
                self.clock.last = None;
            }
            WindowEvent::Occluded(false) | WindowEvent::Resized(_) => window.request_redraw(),
            _ => {}
        }
    }
}

pub(in crate::app) fn run(
    app: App,
    update: impl FnMut(&mut App, Time) + 'static,
    animated: bool,
) -> AppResult {
    let mut runner = Desktop {
        app,
        update,
        animated,
        host: None,
        clock: Clock::default(),
        start: Instant::now(),
        result: Ok(()),
        remaining: std::env::var("TIDE_FRAME_LIMIT")
            .ok()
            .and_then(|s| s.parse().ok()),
    };
    EventLoop::new()
        .map_err(|e| e.to_string())?
        .run_app(&mut runner)
        .map_err(|e| e.to_string())?;
    if runner.remaining.is_some_and(|n| n != 0) && runner.result.is_ok() {
        return Err("Window closed before frame limit".into());
    }
    runner.result
}
