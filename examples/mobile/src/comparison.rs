//! Native comparison viewer. Preset captures exclude system UI.
#[path = "../../common/platform_run.rs"]
mod platform;
use platform::{Demo, Replay, TICKS, capture};
use std::{fs, path::PathBuf};
pub use tide3d::SceneRenderer as Renderer;
use tide3d::{AppResult, Frame, wgpu as gpu};
use winit::event::{Touch, TouchPhase};
#[cfg(target_os = "android")]
use winit::platform::android::activity::AndroidApp;

type Load = Box<dyn Fn(&str) -> Result<Vec<u8>, String>>;
pub struct Session {
    replay: Option<Replay>,
    demo: Demo,
    names: Vec<&'static str>,
    load: Load,
    changed: bool,
    current: usize,
    width: u32,
    playing: bool,
    tick: f64,
    last: Option<f64>,
    capture: bool,
    files: Option<PathBuf>,
}
impl Session {
    #[cfg(target_os = "android")]
    pub fn new(android: &AndroidApp) -> std::result::Result<Self, String> {
        use std::{ffi::CString, io::Read};
        let manager = android.asset_manager();
        let has_sponza = manager.open(&CString::new("sponza.glb").unwrap()).is_some();
        let load = move |name: &str| -> std::result::Result<Vec<u8>, String> {
            let mut asset = manager
                .open(&CString::new(name).map_err(|e| e.to_string())?)
                .ok_or_else(|| format!("Missing {name:?}"))?;
            let mut bytes = Vec::with_capacity(asset.length());
            asset.read_to_end(&mut bytes).map_err(|e| e.to_string())?;
            Ok(bytes)
        };
        Self::open(Box::new(load), has_sponza, android.internal_data_path())
    }
    #[cfg(target_os = "ios")]
    pub fn new() -> Result<Self, String> {
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        let root = exe.parent().ok_or("Missing application bundle")?.to_owned();
        let has_sponza = root.join("sponza.glb").is_file();
        let load: Load = Box::new(move |name| fs::read(root.join(name)).map_err(|e| e.to_string()));
        let files = std::env::var_os("HOME").map(|p| PathBuf::from(p).join("Documents"));
        Self::open(load, has_sponza, files)
    }
    fn open(load: Load, has_sponza: bool, files: Option<PathBuf>) -> Result<Self, String> {
        let mut names = platform::NAMES.to_vec();
        names.extend(
            platform::complex::NAMES
                .into_iter()
                .filter(|&name| name != "sponza" || has_sponza),
        );
        let mut replay = None;
        let mut current = 0;
        // The benchmark runner can request exactly one scene on a cold launch.
        if let Some(dir) = &files {
            let path = dir.join("replay.txt");
            if path.is_file() {
                let request = fs::read_to_string(&path).map_err(|e| e.to_string())?;
                fs::remove_file(path).map_err(|e| e.to_string())?;
                let (name, rotation) = request
                    .trim()
                    .split_once(':')
                    .unwrap_or((request.trim(), "0"));
                current = names
                    .iter()
                    .position(|&n| n == name)
                    .ok_or("Invalid scene")?;
                replay = Some(Replay::new(rotation)?);
            }
        }
        Ok(Self {
            demo: Demo::load(names[current], &load)?,
            names,
            load,
            changed: false,
            current,
            replay,
            width: 0,
            playing: false,
            tick: TICKS[0] as f64,
            last: None,
            capture: true,
            files,
        })
    }
    pub fn measure(
        &mut self,
        device: &gpu::Device,
        queue: &gpu::Queue,
        stage: impl Fn(),
    ) -> Result<bool, String> {
        if device.limits().max_storage_buffers_per_shader_stage < 6
            && self.names.contains(&"actor_parade")
        {
            self.names.retain(|&name| name != "actor_parade");
            if self.demo.name == "actor_parade" && self.replay.is_some() {
                return Err("Unsupported actor_parade: need six storage buffers".into());
            }
            self.current = self
                .names
                .iter()
                .position(|&n| n == self.demo.name)
                .unwrap_or(0);
            self.changed |= self.names[self.current] != self.demo.name;
            eprintln!("Tide3D skipping actor_parade on this adapter");
        }
        if let (Some(run), Some(dir)) = (&mut self.replay, &self.files)
            && run
                .pass(&mut self.demo, device, queue, stage, dir)
                .map_err(|e| e.to_string())?
        {
            self.replay = None;
            eprintln!("Tide3D replay complete {}", self.demo.name);
        }
        Ok(self.replay.is_some())
    }
    pub fn renderer(device: &gpu::Device) -> Renderer {
        Renderer::new(device)
    }
    pub fn draw(&mut self, renderer: &mut Renderer, frame: Frame<'_>) -> AppResult {
        if std::mem::take(&mut self.changed) {
            *renderer = Renderer::new(frame.device);
            self.demo = Demo::load(self.names[self.current], &self.load)?;
        }
        let demo = &mut self.demo;
        let tick = self.tick as u32;
        demo.update(tick)?;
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
        self.playing || self.replay.is_some()
    }
    pub fn touch(&mut self, touch: Touch) {
        if self.replay.is_some() || touch.phase != TouchPhase::Started || self.width == 0 {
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
            self.current = (self.current + 1) % self.names.len();
            self.changed = true;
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
