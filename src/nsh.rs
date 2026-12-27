//! Native Shell adapters for static boxes and animated indexed meshes.
use crate::mesh::{MeshRenderer, PerspectiveCamera};
use crate::{Camera, Frame, Instance, Mesh, Renderer};
use nsh_gpu::{GpuContext, GpuFrame, GpuRenderer};
use serde_json::Value;
use std::{sync::Arc, time::Duration};

pub struct View {
    instances: Arc<[Instance]>,
    camera: Camera,
    finish: Option<&'static str>,
    renderer: Option<Renderer>,
}
impl View {
    pub fn new(instances: Arc<[Instance]>, camera: Camera) -> Self {
        Self {
            instances,
            camera,
            finish: None,
            renderer: None,
        }
    }
    pub fn with_finish(mut self, source: &'static str) -> Self {
        self.finish = Some(source);
        self
    }
}
impl GpuRenderer for View {
    fn prepare(&mut self, cx: &GpuContext<'_>) {
        let mut renderer = match self.finish {
            Some(source) => Renderer::with_finish(cx.device(), source),
            None => Renderer::new(cx.device()),
        };
        renderer.sync(cx.device(), cx.queue(), &self.instances);
        self.renderer = Some(renderer);
    }
    fn render(&mut self, frame: &mut GpuFrame<'_>) {
        let renderer = self.renderer.as_mut().expect("NSH must prepare first");
        with_frame(frame, |dst| renderer.draw(dst, &self.camera));
    }
}

// NSH exposes the encoder via a mutable borrow. Hold independent wgpu handle
// clones for the rest of the frame and leave submission to the host.
fn with_frame(frame: &mut GpuFrame<'_>, draw: impl FnOnce(Frame<'_>)) {
    let target = frame.target().clone();
    let device = frame.device().clone();
    let queue = frame.queue().clone();
    draw(Frame {
        device: &device,
        queue: &queue,
        target: &target,
        format: frame.format(),
        size: (frame.width(), frame.height()),
        encoder: frame.encoder(),
    });
}

/// The application owns the model and the camera policy. Sampling updates
/// vertices, material factors and transforms in place, keeping texture handles
/// and topology fixed. Each factory invocation should return a fresh scene.
pub trait MeshScene: Send + 'static {
    fn meshes(&self) -> &[Mesh];
    fn sample(&mut self, seconds: f32) -> Result<(), String>;
    fn camera(&self, yaw: f32, aspect: f32) -> PerspectiveCamera;
}

#[derive(Default)]
struct Playback {
    elapsed: Duration,
    last: Option<Duration>,
    paused: bool,
}

impl Playback {
    fn pause(&mut self, paused: bool) {
        if self.paused != paused {
            self.paused = paused;
            self.last = None;
        }
    }

    fn advance(&mut self, now: Duration) -> bool {
        if self.paused {
            return false;
        }
        let Some(last) = self.last.replace(now) else {
            return false;
        };
        let delta = now.saturating_sub(last);
        self.elapsed = self.elapsed.saturating_add(delta);
        !delta.is_zero()
    }
}

/// An NSH GPU view with a local playback clock. Set the `yaw` prop in radians
/// and `paused` as a boolean or animated number. A paused view only redraws
/// when the host invalidates it, for example on a camera or size change.
pub struct MeshView<S> {
    scene: S,
    renderer: Option<MeshRenderer>,
    playback: Playback,
    yaw: f32,
    error: Option<String>,
    reported: bool,
}

impl<S: MeshScene> MeshView<S> {
    pub fn new(scene: S) -> Self {
        Self {
            scene,
            renderer: None,
            playback: Playback::default(),
            yaw: 0.,
            error: None,
            reported: false,
        }
    }

    /// Release all device resources and detach the time origin. The model,
    /// playback position and camera controls survive a subsequent prepare.
    pub fn unmount(&mut self) {
        self.renderer = None;
        self.playback.last = None;
    }

    pub fn elapsed(&self) -> Duration {
        self.playback.elapsed
    }

    /// A sampling or mesh validation failure stops animation and sends one
    /// `error` event. Prepare again to retry on the current pose.
    pub fn error(&self) -> Option<&str> {
        self.error.as_deref()
    }
}

impl<S: MeshScene> GpuRenderer for MeshView<S> {
    fn prepare(&mut self, cx: &GpuContext<'_>) {
        self.unmount();
        let mut renderer = MeshRenderer::new(cx.device());
        self.error = self
            .scene
            .sample(self.elapsed().as_secs_f32())
            .and_then(|()| renderer.upload(cx.device(), cx.queue(), self.scene.meshes()))
            .err();
        self.renderer = Some(renderer);
        self.reported = false;
    }

    fn set_prop(&mut self, name: &str, value: Option<&Value>) {
        match (name, value) {
            ("yaw", None) => self.yaw = 0.,
            ("paused", None) => self.playback.pause(false),
            ("paused", Some(Value::Bool(paused))) => self.playback.pause(*paused),
            (_, Some(value)) => {
                if let Some(number) = value.as_f64() {
                    self.set_animated_number(name, number);
                }
            }
            _ => {}
        }
    }

    fn set_animated_number(&mut self, name: &str, value: f64) {
        let value = value as f32;
        if !value.is_finite() {
            return;
        }
        match name {
            "yaw" => self.yaw = value,
            "paused" => self.playback.pause(value >= 0.5),
            _ => {}
        }
    }

    fn animating(&self) -> bool {
        self.renderer.is_some() && !self.playback.paused && self.error.is_none()
    }

    fn render(&mut self, frame: &mut GpuFrame<'_>) {
        let Some(renderer) = &mut self.renderer else {
            return;
        };
        if frame.width() == 0 || frame.height() == 0 {
            self.playback.last = None;
            return;
        }
        if self.error.is_none() && self.playback.advance(frame.time()) {
            self.error = self
                .scene
                .sample(self.playback.elapsed.as_secs_f32())
                .and_then(|()| renderer.update(frame.queue(), self.scene.meshes()))
                .err();
        }
        if !self.reported
            && let Some(message) = &self.error
        {
            frame.emit("error", Value::String(message.clone()));
            self.reported = true;
        }
        let camera = self
            .scene
            .camera(self.yaw, frame.width() as f32 / frame.height() as f32);
        with_frame(frame, |dst| renderer.draw(dst, &camera));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pause_and_rebase_do_not_advance_animation() {
        let mut clock = Playback::default();
        let at = Duration::from_secs;
        assert!(!clock.advance(at(20)));
        assert!(clock.advance(at(21)));
        clock.pause(true);
        assert!(!clock.advance(at(42)));
        clock.pause(false);
        assert!(!clock.advance(at(70)));
        // Identical animated props can be sent on consecutive frames.
        clock.pause(false);
        assert!(clock.advance(at(71)));
        assert_eq!(clock.elapsed, at(2));
        assert!(!clock.advance(at(0)));
        assert!(clock.advance(at(1)));
        assert_eq!(clock.elapsed, at(3));
    }
}
