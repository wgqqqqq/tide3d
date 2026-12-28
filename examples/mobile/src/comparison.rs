//! Android viewer for the same three Rust modules used by the browser benchmark.
//! Paused frames also render to an RGBA8 target for pixel checks without system UI.
#[path = "../../common/advanced.rs"]
mod advanced;
#[path = "../../common/performance_renderbundle.rs"]
mod bundle;
#[allow(dead_code)]
#[path = "../../common/capture.rs"]
mod capture;
#[path = "../../common/lights_dynamic.rs"]
mod lights;
#[path = "../../common/instancing_scatter.rs"]
mod scatter;

use std::{ffi::CStr, fs, io::Read, path::PathBuf};
pub use tide3d::SceneRenderer as Renderer;
use tide3d::{App, AppResult, Frame, wgpu as gpu};
use winit::{
    event::{Touch, TouchPhase},
    platform::android::activity::AndroidApp,
};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const SIZE: gpu::Extent3d = gpu::Extent3d {
    width: 768,
    height: 512,
    depth_or_array_layers: 1,
};
const TICKS: [u32; 3] = [221, 90, 420];

enum Animation {
    Flowers(Box<scatter::Field>),
    Bundle,
    Lights(lights::Lights),
}
struct Demo {
    name: &'static str,
    app: App,
    animation: Animation,
}

pub struct Session {
    demos: [Demo; 3],
    current: usize,
    width: u32,
    playing: bool,
    tick: f64,
    last: Option<f64>,
    capture: bool,
    files: Option<PathBuf>,
}
impl Session {
    pub fn new(android: &AndroidApp) -> std::result::Result<Self, String> {
        let manager = android.asset_manager();
        let load = |name: &CStr| -> std::result::Result<Vec<u8>, String> {
            let mut asset = manager
                .open(name)
                .ok_or_else(|| format!("Missing {name:?}"))?;
            let mut bytes = Vec::with_capacity(asset.length());
            asset.read_to_end(&mut bytes).map_err(|e| e.to_string())?;
            Ok(bytes)
        };
        let (flowers, field) =
            scatter::create(&load(c"instancing_scatter.glb")?, &load(c"Flower.glb")?)?;
        let bundle = bundle::create(&load(c"performance_renderbundle.glb")?)?;
        let (lights, orbits) = lights::create(&load(c"lights_dynamic.glb")?)?;
        Ok(Self {
            demos: [
                Demo {
                    name: "instancing_scatter",
                    app: flowers,
                    animation: Animation::Flowers(Box::new(field)),
                },
                Demo {
                    name: "performance_renderbundle",
                    app: bundle,
                    animation: Animation::Bundle,
                },
                Demo {
                    name: "lights_dynamic",
                    app: lights,
                    animation: Animation::Lights(orbits),
                },
            ],
            current: 0,
            width: 0,
            playing: false,
            tick: TICKS[0] as f64,
            last: None,
            capture: true,
            files: android.internal_data_path(),
        })
    }
    pub fn renderer(device: &gpu::Device) -> Renderer {
        Renderer::new(device)
    }
    pub fn draw(&mut self, renderer: &mut Renderer, frame: Frame<'_>) -> AppResult {
        let demo = &mut self.demos[self.current];
        let tick = self.tick as u32;
        match &mut demo.animation {
            Animation::Flowers(f) => f.frame(&mut demo.app, tick),
            Animation::Bundle => bundle::frame(&mut demo.app, tick),
            Animation::Lights(l) => l.frame(&mut demo.app, tick),
        }
        if std::mem::take(&mut self.capture)
            && !self.playing
            && let Some(dir) = &self.files
        {
            // Only preset changes perform a readback. Playback goes straight
            // to the swapchain, including after an orientation change.
            let host = capture::Host::on_device(frame.device.clone(), frame.queue.clone());
            let pixels = host
                .capture(renderer, &mut demo.app)
                .map_err(|e| e.to_string())?;
            let name = format!("{}-{tick}.rgba", demo.name);
            let tmp = dir.join("capture.tmp");
            fs::create_dir_all(dir)
                .and_then(|_| fs::write(&tmp, pixels))
                .and_then(|_| fs::rename(tmp, dir.join(&name)))
                .map_err(|e| e.to_string())?;
            eprintln!(
                "Tide3D captured {name} instances={} draws={}",
                renderer.stats().instances,
                renderer.stats().draw_calls
            );
        }
        renderer.render(frame, &mut demo.app)
    }
    pub fn reset(&mut self) {
        self.last = None;
    }
    pub fn resize(&mut self, w: u32, _h: u32) {
        if self.width != w {
            self.width = w;
            self.reset();
        }
    }
    pub fn focus(&mut self, _focused: bool) {
        self.reset();
    }
    pub fn visible(&mut self, _visible: bool) {
        self.reset();
    }
    pub fn suspend(&mut self) {
        self.reset();
    }
    pub fn resume(&mut self) {
        self.reset();
    }
    pub fn advance(&mut self, seconds: f64) -> bool {
        if self.playing
            && let Some(previous) = self.last.replace(seconds)
        {
            self.tick = (self.tick + (seconds - previous).clamp(0., 0.1) * 60.) % 720.;
        }
        self.playing
    }
    pub fn touch(&mut self, touch: Touch) {
        if touch.phase != TouchPhase::Started || self.width == 0 {
            return;
        }
        let x = touch.location.x / f64::from(self.width);
        self.reset();
        if (1. / 3. ..2. / 3.).contains(&x) {
            self.playing = !self.playing;
            eprintln!("Tide3D playing={} tick={}", self.playing, self.tick as u32);
            return;
        }
        self.playing = false;
        self.capture = true;
        if x > 0.5 {
            self.current = (self.current + 1) % self.demos.len();
            self.tick = TICKS[0] as f64;
        } else {
            let next = TICKS
                .iter()
                .position(|&t| t == self.tick as u32)
                .map_or(0, |i| (i + 1) % TICKS.len());
            self.tick = TICKS[next] as f64;
        }
    }
}
