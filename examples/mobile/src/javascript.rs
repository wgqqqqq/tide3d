//! Bundled JS only. The app's writable directory selects a scene by name
//! for a replay, but cannot inject code. No browser or networking required.
use std::{fs, path::PathBuf, sync::Arc};
use tide3d::{
    AppResult, Frame,
    asset_pack::{AssetManifest, AssetPackReader, FnAssetSource, SourceError},
    platform::TouchPhase as Phase,
    wgpu as gpu,
};
use tide3d_js::{NativeScene, replay};
use winit::event::{Touch, TouchPhase};

#[cfg(target_os = "ios")]
fn panel_mask(text: &str, size: u32, limit: u32, height: u32, pixels: &mut [u8]) -> u32 {
    unsafe extern "C" {
        fn tide_panel_mask(
            bytes: *const u8,
            len: usize,
            size: u32,
            limit: u32,
            height: u32,
            pixels: *mut u8,
        ) -> u32;
    }
    if size > 512 || limit > 8192 || height > 768 || pixels.len() < (4 * limit * height) as usize {
        return 0;
    }
    // SAFETY: ios/panel.c borrows UTF-8 and writes at most limit * height
    // tightly packed RGBA pixels. Neither pointer escapes this call.
    unsafe {
        tide_panel_mask(
            text.as_ptr(),
            text.len(),
            size,
            limit,
            height,
            pixels.as_mut_ptr(),
        )
    }
}

#[path = "game_sample.rs"]
mod game_sample;
use game_sample::GameSample;
#[cfg(target_os = "ios")]
#[path = "ios_display.rs"]
mod ios_display;

pub type Renderer = Option<NativeScene>;
type Load = Box<dyn Fn(&str) -> Result<String, String>>;
type LoadBytes = Arc<dyn Fn(&str) -> Result<Vec<u8>, SourceError> + Send + Sync>;
pub struct Session {
    load: Load,
    asset_pack: Option<Arc<AssetPackReader>>,
    names: Vec<String>,
    current: usize,
    reload: bool,
    width: u32,
    height: u32,
    game: bool,
    sample: Option<GameSample>,
    timeline: bool,
    #[cfg(target_os = "ios")]
    display: Option<ios_display::Display>,
    screen: Option<Box<dyn Fn(bool)>>,
    touches: Vec<(u64, Phase, f64, f64)>,
    blurred: bool,
    storage_dir: Option<PathBuf>,
    pointer: Option<(f64, f64)>,
    replay: Option<PathBuf>,
    ticket: Option<String>,
    finished_probe: bool,
    last: Option<f64>,
    ms: f64,
}
impl Session {
    #[cfg(target_os = "android")]
    pub fn new(app: &winit::platform::android::activity::AndroidApp) -> Result<Self, String> {
        use std::{ffi::CString, io::Read};
        let manager = app.asset_manager();
        let manager_bytes = app.asset_manager();
        let load = move |name: &str| {
            let mut asset = manager
                .open(&CString::new(name).map_err(|e| e.to_string())?)
                .ok_or_else(|| format!("Missing bundle asset {name}"))?;
            let mut text = String::with_capacity(asset.length());
            asset.read_to_string(&mut text).map_err(|e| e.to_string())?;
            Ok(text)
        };
        let load_bytes: LoadBytes = Arc::new(move |name: &str| {
            let cname = CString::new(name).map_err(|e| SourceError::Io(e.to_string()))?;
            let mut asset = manager_bytes
                .open(&cname)
                .ok_or_else(|| SourceError::NotFound(name.to_owned()))?;
            let mut bytes = Vec::with_capacity(asset.length());
            asset
                .read_to_end(&mut bytes)
                .map_err(|e| SourceError::Io(e.to_string()))?;
            Ok(bytes)
        });
        let mut session = Self::open(Box::new(load), load_bytes, app.internal_data_path())?;
        if session.timeline {
            let window = app.clone();
            session.screen = Some(Box::new(move |on| {
                use winit::platform::android::activity::WindowManagerFlags as Flags;
                let keep = Flags::KEEP_SCREEN_ON;
                if on {
                    window.set_window_flags(keep, Flags::empty());
                } else {
                    window.set_window_flags(Flags::empty(), keep);
                }
            }));
        }
        Ok(session)
    }
    #[cfg(target_os = "ios")]
    pub fn new() -> Result<Self, String> {
        let _ = tide3d_js::install_panel_rasterizer(panel_mask);
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        let root = exe.parent().ok_or("Missing application bundle")?.to_owned();
        let bytes_root = root.clone();
        let load = move |name: &str| fs::read_to_string(root.join(name)).map_err(|e| e.to_string());
        let load_bytes: LoadBytes = Arc::new(move |name: &str| {
            fs::read(bytes_root.join(name)).map_err(|e| {
                if e.kind() == std::io::ErrorKind::NotFound {
                    SourceError::NotFound(name.to_owned())
                } else {
                    SourceError::Io(e.to_string())
                }
            })
        });
        let files = std::env::var_os("HOME").map(|p| PathBuf::from(p).join("Documents"));
        let mut session = Self::open(Box::new(load), load_bytes, files)?;
        if session.timeline {
            session.screen = Some(Box::new(|on| {
                unsafe extern "C" {
                    fn tide3d_ios_keep_awake(enabled: i32);
                }
                // SAFETY: called synchronously on the UIKit drawing thread.
                unsafe { tide3d_ios_keep_awake(i32::from(on)) }
            }));
        }
        Ok(session)
    }
    fn open(load: Load, load_bytes: LoadBytes, files: Option<PathBuf>) -> Result<Self, String> {
        let asset_pack = match load("asset-manifest.json") {
            Ok(text) => {
                let manifest = AssetManifest::parse_json(&text).map_err(|e| e.to_string())?;
                let reader = move |rel: &str| load_bytes(rel);
                Some(Arc::new(AssetPackReader::new(
                    manifest,
                    Box::new(FnAssetSource::new(reader)),
                )))
            }
            Err(_) => None,
        };
        let manifest: serde_json::Value =
            serde_json::from_str(&load("manifest.json")?).map_err(|e| e.to_string())?;
        let names: Vec<_> = manifest["cases"]
            .as_array()
            .ok_or("Invalid case manifest")?
            .iter()
            .filter_map(|c| c["name"].as_str().map(str::to_owned))
            .collect();
        if names.is_empty() {
            return Err("No JS scenes bundled".into());
        }
        let game = names.len() == 1 && manifest["game"].as_bool() == Some(true);
        let sample = if game && manifest["sample"] == true {
            files.clone().map(|dir| {
                GameSample::new(
                    dir,
                    manifest["cases"][0]["sha256"].as_str().unwrap_or_default(),
                )
            })
        } else {
            None
        };
        let storage_dir = files.as_ref().map(|dir| dir.join("tide-saves"));
        let replay = files.filter(|dir| !game && dir.join("replay.txt").is_file());
        let mut current = 0;
        let mut ticket = None;
        if let Some(dir) = &replay {
            let request = dir.join("replay.txt");
            let name = fs::read_to_string(&request).map_err(|e| e.to_string())?;
            fs::remove_file(request).map_err(|e| e.to_string())?;
            let mut fields = name.split_whitespace();
            let name = fields.next().ok_or("Missing replay name")?;
            if let Some(token) = fields.next() {
                if token.len() != 32
                    || !token.bytes().all(|x| x.is_ascii_hexdigit())
                    || fields.next().is_some()
                {
                    return Err("Invalid probe ticket".into());
                }
                ticket = Some(token.to_owned());
            }
            current = names
                .iter()
                .position(|n| n == name.trim())
                .ok_or("Unknown JS scene")?;
        }
        Ok(Self {
            load,
            asset_pack,
            names,
            current,
            reload: true,
            width: 0,
            height: 0,
            game,
            sample,
            timeline: game && manifest["timeline"] == true,
            #[cfg(target_os = "ios")]
            display: None,
            screen: None,
            touches: Vec::new(),
            blurred: false,
            storage_dir,
            pointer: None,
            replay,
            ticket,
            finished_probe: false,
            last: None,
            ms: 0.,
        })
    }

    pub fn measure(
        &mut self,
        device: &gpu::Device,
        queue: &gpu::Queue,
        stage: impl Fn(),
    ) -> Result<bool, String> {
        // A one-shot probe should not build the whole game again just
        // to present an unrelated live frame while its files are being read.
        if self.finished_probe {
            return Ok(true);
        }
        if let Some(dir) = self.replay.take() {
            let name = &self.names[self.current];
            let source = (self.load)(&format!("{name}.js"))?;
            replay::run(device, queue, &source, &dir, name, stage).map_err(|e| e.to_string())?;
            if let Some(ticket) = self.ticket.take() {
                let manifest: serde_json::Value =
                    serde_json::from_str(&(self.load)("manifest.json")?)
                        .map_err(|e| e.to_string())?;
                let case = &manifest["cases"][self.current];
                let receipt =
                    serde_json::json!({"ticket":ticket,"name":name,"sha256":case["sha256"]});
                let tmp = dir.join("probe.tmp");
                fs::write(&tmp, receipt.to_string()).map_err(|e| e.to_string())?;
                fs::rename(tmp, dir.join("probe.json")).map_err(|e| e.to_string())?;
                self.finished_probe = true;
            }
            eprintln!("Tide3D JS replay complete {name}");
            return Ok(self.finished_probe);
        }
        Ok(false)
    }

    pub fn renderer(_: &gpu::Device) -> Renderer {
        None
    }

    #[cfg(target_os = "ios")]
    pub fn surface(
        &mut self,
        instance: &gpu::Instance,
        window: Arc<winit::window::Window>,
    ) -> Result<gpu::Surface<'static>, Box<dyn std::error::Error>> {
        if !self.timeline || self.sample.is_none() {
            return Ok(instance.create_surface(window)?);
        }
        let (display, surface) = ios_display::Display::attach(instance, &window)?;
        self.display = Some(display);
        Ok(surface)
    }

    pub fn draw(&mut self, renderer: &mut Renderer, frame: Frame<'_>) -> AppResult {
        if self.reload || renderer.is_none() {
            let name = &self.names[self.current];
            let source = (self.load)(&format!("{name}.js"))?;
            *renderer = None;
            let mut scene = NativeScene::new_with_host(
                frame.device,
                frame.queue,
                &source,
                frame.size,
                self.storage_dir.clone(),
                self.asset_pack.clone(),
                false,
            )?;
            self.game |= self.names.len() == 1 && scene.is_game();
            if let Some(sample) = &mut self.sample {
                scene.sample_frames();
                if self.timeline {
                    let info = frame.device.adapter_info();
                    sample.start_timeline(format!("{:?} / {}", info.backend, info.name));
                    if let Some(keep) = &self.screen {
                        keep(true);
                    }
                }
            }
            *renderer = Some(scene);
            self.reload = false;
            self.last = None;
            self.ms = 0.;
            eprintln!("Tide3D JS live {name}");
        }
        let scene = renderer.as_mut().unwrap();
        if std::mem::take(&mut self.blurred) {
            scene.blur()?;
        }
        for (id, phase, x, y) in self.touches.drain(..) {
            scene.touch(id, phase, x, y)?;
            if let Some(sample) = &mut self.sample {
                sample.delivered(id, phase);
            }
        }
        if let Some((x, y)) = self.pointer.take() {
            scene.pointer_move(x, y)?;
        }
        scene.draw(frame, self.ms)?;
        Ok(())
    }

    pub fn presented(&mut self, renderer: &Renderer) -> Result<bool, String> {
        let animate = renderer
            .as_ref()
            .expect("presented JS scene")
            .frame_pending()?;
        if !animate {
            self.reset();
        }
        if let Some(sample) = &mut self.sample
            && let Err(error) = sample.presented(self.width, self.height, animate)
        {
            eprintln!("Tide3D game sample disabled: {error}");
            self.sample = None;
        }
        #[cfg(target_os = "ios")]
        if let (Some(sample), Some(display)) = (&self.sample, &mut self.display)
            && let Err(error) = sample.capture_display(display)
        {
            eprintln!("Tide3D display recording disabled: {error}");
            self.sample = None;
        }
        if self.screen.is_some()
            && !self.sample.as_ref().is_some_and(GameSample::measuring)
            && let Some(keep) = self.screen.take()
        {
            keep(false);
        }
        Ok(animate)
    }

    pub fn reset(&mut self) {
        self.last = None;
    }
    pub fn suspend(&mut self) {
        self.focus(false);
        #[cfg(target_os = "ios")]
        {
            self.display = None;
        }
    }
    pub fn resume(&mut self) {
        self.reset();
    }
    pub fn blur(&mut self, renderer: Option<&Renderer>) -> AppResult {
        if self.game {
            if let Some(sample) = &mut self.sample {
                sample.blur();
            }
            if let Some(scene) = renderer.and_then(Option::as_ref) {
                scene.blur()?;
            } else {
                self.blurred = true;
            }
        }
        Ok(())
    }
    pub fn focus(&mut self, focused: bool) {
        if !focused && self.game {
            self.touches.clear();
        }
        self.reset();
    }
    pub fn visible(&mut self, visible: bool) {
        self.focus(visible);
    }
    pub fn resize(&mut self, w: u32, h: u32) {
        self.width = w;
        self.height = h;
    }
    pub fn advance(&mut self, seconds: f64) -> bool {
        if let Some(prev) = self.last.replace(seconds) {
            self.ms += (seconds - prev).clamp(0., 0.1) * 1000.;
        }
        true
    }
    pub fn touch(&mut self, touch: Touch) {
        if self.replay.is_some() || self.width == 0 || self.height == 0 {
            return;
        }
        let (x, y) = (touch.location.x, touch.location.y);
        let fraction = x / f64::from(self.width);
        if self.game {
            // Preserve edges and simultaneous fingers even between display frames.
            let phase = match touch.phase {
                TouchPhase::Started => Phase::Start,
                TouchPhase::Moved => Phase::Move,
                TouchPhase::Ended => Phase::End,
                TouchPhase::Cancelled => Phase::Cancel,
            };
            self.touches
                .push((touch.id, phase, fraction, y / f64::from(self.height)));
        } else if touch.phase == TouchPhase::Started && !(0.1..0.9).contains(&fraction) {
            let count = self.names.len();
            let offset = if fraction < 0.5 { count - 1 } else { 1 };
            self.current = (self.current + offset) % count;
            self.pointer = None;
            self.reload = true;
        } else if matches!(touch.phase, TouchPhase::Started | TouchPhase::Moved) {
            self.pointer = Some((x, y));
        }
    }
}
