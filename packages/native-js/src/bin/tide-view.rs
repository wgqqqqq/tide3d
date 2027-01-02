//! Live desktop host for the same trusted bundles consumed by tide-js.
#![forbid(unsafe_code)]

#[cfg(any(target_arch = "wasm32", target_os = "ios", target_os = "android"))]
fn main() {}

#[cfg(not(any(target_arch = "wasm32", target_os = "ios", target_os = "android")))]
pub fn main() -> Result<(), Box<dyn std::error::Error>> {
    desktop::run()
}

#[cfg(not(any(target_arch = "wasm32", target_os = "ios", target_os = "android")))]
#[path = "tide-view/display.rs"]
mod display;

#[cfg(not(any(target_arch = "wasm32", target_os = "ios", target_os = "android")))]
#[path = "tide-view/resize_probe.rs"]
mod resize_probe;

#[cfg(not(any(target_arch = "wasm32", target_os = "ios", target_os = "android")))]
mod desktop {
    use super::display::Display;
    use std::{
        env, fs,
        path::{Path, PathBuf},
        sync::Arc,
        time::{Duration, Instant},
    };
    use tide3d::{
        Frame,
        wgpu::{self as gpu, CurrentSurfaceTexture as Image},
    };
    use tide3d_js::{NativeScene, OffscreenFrames};
    use winit::{
        application::ApplicationHandler,
        dpi::{LogicalSize, PhysicalSize},
        event::{ElementState, MouseButton, WindowEvent},
        event_loop::{ActiveEventLoop, ControlFlow, EventLoop},
        keyboard::{KeyCode, PhysicalKey},
        window::{Window, WindowId},
    };

    type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
    const USAGE: &str = "Usage: tide-view [bundle-directory [scene-name] | bundle.js]\nGallery: Left / Right to switch scenes, R to reload    Esc: exit";

    struct Scenes {
        files: Vec<PathBuf>,
        index: usize,
    }

    impl Scenes {
        fn open(root: &Path, start: Option<&str>) -> Result<Self> {
            if root.is_file() && root.extension().is_some_and(|s| s == "js") {
                if start.is_some() {
                    return Err(USAGE.into());
                }
                return Ok(Self {
                    files: vec![root.to_owned()],
                    index: 0,
                });
            }
            let path = root.join("manifest.json");
            let json = fs::read(&path).map_err(|e| format!("{}: {e}", path.display()))?;
            let manifest: serde_json::Value = serde_json::from_slice(&json)?;
            let mut files = Vec::new();
            let mut index = None;
            for row in manifest["cases"]
                .as_array()
                .ok_or("Missing manifest cases")?
            {
                let name = row["name"].as_str().ok_or("Missing scene name")?;
                if name.is_empty()
                    || !name
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
                {
                    return Err(format!("Invalid scene name {name:?}").into());
                }
                if Some(name) == start {
                    index = Some(files.len());
                }
                files.push(root.join(format!("{name}.js")));
            }
            if files.is_empty() {
                return Err("Empty bundle manifest".into());
            }
            if let Some(name) = start
                && index.is_none()
            {
                return Err(format!("Unknown scene {name:?} in {}", path.display()).into());
            }
            Ok(Self {
                files,
                index: index.unwrap_or(0),
            })
        }
    }

    struct View {
        window: Arc<Window>,
        display: Display,
        resize_probe: Option<super::resize_probe::ResizeProbe>,
        size: (u32, u32),
        scene: Option<NativeScene>,
        start: Instant,
        pointer: Option<(f64, f64)>,
        cursor: Option<(f64, f64)>,
        dragging: bool,
        record: Option<PathBuf>,
        hidden: bool,
        replay: bool,
        // Covered captures and Win32 blits render to a readable GPU target.
        offscreen: Option<gpu::Texture>,
        pending_offscreen: OffscreenFrames,
        next_draw: Option<Instant>,
        offscreen_frames: u64,
        // Only surface replays collect this trace. Keep capture IO out of timings.
        last_present: Option<Instant>,
        unavailable: u32,
        timing: Vec<[f64; 6]>,
    }

    impl View {
        fn open(window: Arc<Window>, limit: Option<u32>) -> Result<Self> {
            let resize_probe = env::var_os("TIDE_VIEW_RESIZE_AT")
                .map(|steps| super::resize_probe::ResizeProbe::new(&steps.to_string_lossy(), limit))
                .transpose()?;
            let record = env::var_os("TIDE_VIEW_RECORD").map(PathBuf::from);
            if let Some(dir) = &record {
                fs::create_dir_all(dir)?;
            }
            let strict =
                record.is_some() && env::var("TIDE_VIEW_SURFACE_REPLAY").as_deref() == Ok("1");
            let replay = strict
                || (record.is_some() && env::var("TIDE_VIEW_WINDOW_REPLAY").as_deref() == Ok("1"));
            let size = window.inner_size();
            let size = (size.width.max(1), size.height.max(1));
            let display = Display::open(&window, size, record.is_some(), strict)?;
            window.request_redraw();
            Ok(Self {
                window,
                display,
                resize_probe,
                size,
                scene: None,
                start: Instant::now(),
                pointer: None,
                cursor: None,
                dragging: false,
                replay,
                record,
                hidden: false,
                offscreen: None,
                pending_offscreen: OffscreenFrames::default(),
                next_draw: Some(Instant::now() + Duration::from_millis(250)),
                offscreen_frames: 0,
                last_present: None,
                unavailable: 0,
                timing: Vec::new(),
            })
        }

        fn draw(
            &mut self,
            list: &Scenes,
            remaining: &mut Option<u32>,
            event_loop: &ActiveEventLoop,
        ) -> Result<()> {
            // A queued redraw can arrive after the final recorded checkpoint.
            if event_loop.exiting() {
                return Ok(());
            }
            #[cfg(windows)]
            let pending = self.display.pending_maximize(&self.window, self.size);
            let size = self.window.inner_size();
            let size = (size.width, size.height);
            #[cfg(windows)]
            let size = pending.as_ref().map_or(size, |command| command.1);
            if (self.hidden && self.record.is_none()) || size.0 == 0 || size.1 == 0 {
                return Ok(());
            }
            self.display.check_device()?;
            if size != self.size {
                if env::var_os("TIDE_GPU_PROGRESS").is_some() {
                    eprintln!(
                        "Window drawable: {}x{} -> {}x{}",
                        self.size.0, self.size.1, size.0, size.1
                    );
                }
                self.display.resize(&self.window, size)?;
                self.size = size;
                self.offscreen = None;
            }
            let format = self.display.format();
            let path = &list.files[list.index];
            if self.scene.is_none() {
                let js =
                    fs::read_to_string(path).map_err(|e| format!("{}: {e}", path.display()))?;
                let asset_dir = env::var_os("TIDE_ASSET_DIR")
                    .map(PathBuf::from)
                    .or_else(|| path.parent().map(Path::to_path_buf))
                    .filter(|dir| dir.join("asset-manifest.json").is_file());
                let asset_pack = asset_dir
                    .map(tide3d::asset_pack::AssetPackReader::open_dir)
                    .transpose()
                    .map_err(|e| format!("asset pack: {e}"))?
                    .map(Arc::new);
                let mut scene = NativeScene::new_with_host(
                    &self.display.device,
                    &self.display.queue,
                    &js,
                    size,
                    env::var_os("TIDE_SAVE_DIR").map(Into::into),
                    asset_pack,
                    false,
                )
                .map_err(|e| format!("{}: {e}", path.display()))?;
                let game = list.files.len() == 1 && scene.is_game();
                if game && env::var("TIDE_GAME_SAMPLE").as_deref() == Ok("1") {
                    scene.sample_frames();
                }
                self.scene = Some(scene);
                self.start = Instant::now();
                let name = path.file_stem().unwrap_or_default().to_string_lossy();
                if game {
                    self.window.set_title(&format!("Tide3D   ·   {name}"));
                } else {
                    self.window.set_title(&format!(
                        "Tide3D   ·   {name}   {}/{}   ·   ←  →    R reload",
                        list.index + 1,
                        list.files.len()
                    ));
                }
                eprintln!("Loaded {}", path.display());
            }
            let blit = self.display.surface().is_none() && !self.hidden;
            let acquire = (self.replay && !blit).then(Instant::now);
            let image = if let Some(surface) = self.display.surface().filter(|_| !self.hidden) {
                match surface.get_current_texture() {
                    Image::Success(image) => Some(image),
                    Image::Suboptimal(image) => {
                        self.size = (0, 0);
                        Some(image)
                    }
                    Image::Outdated | Image::Timeout => {
                        self.size = (0, 0);
                        self.window.request_redraw();
                        return Ok(());
                    }
                    Image::Lost => {
                        self.display.recreate_surface(&self.window, size)?;
                        self.window.request_redraw();
                        return Ok(());
                    }
                    Image::Occluded if self.record.is_some() => None,
                    // A visible window can fail to acquire a drawable on
                    // launch without another OS visibility notification.
                    // Retry acquisition only, never advance a hidden game.
                    Image::Occluded => {
                        self.next_draw = Some(Instant::now() + Duration::from_millis(100));
                        return Ok(());
                    }
                    Image::Validation => return Err("Invalid presentation surface".into()),
                }
            } else {
                None
            };
            // A newly launched Mac window can be occluded while becoming visible.
            // Surface benchmarks must not advance the replay on offscreen frames.
            if image.is_none() && self.replay && !blit {
                self.unavailable = self.unavailable.saturating_add(1);
                self.next_draw = Some(Instant::now() + Duration::from_millis(16));
                return Ok(());
            }
            let acquired = acquire.map(|_| Instant::now());
            let texture = if let Some(frame) = &image {
                self.next_draw = None;
                self.offscreen = None;
                &frame.texture
            } else {
                // Offscreen targets have no swapchain backpressure.
                self.pending_offscreen.begin(&self.display.device)?;
                self.offscreen_frames += 1;
                self.next_draw = Some(Instant::now() + Duration::from_millis(17));
                self.offscreen.get_or_insert_with(|| {
                    self.display.device.create_texture(&gpu::TextureDescriptor {
                        label: Some("Window readback"),
                        size: gpu::Extent3d {
                            width: size.0,
                            height: size.1,
                            depth_or_array_layers: 1,
                        },
                        mip_level_count: 1,
                        sample_count: 1,
                        dimension: gpu::TextureDimension::D2,
                        format,
                        usage: gpu::TextureUsages::RENDER_ATTACHMENT | gpu::TextureUsages::COPY_SRC,
                        view_formats: &[],
                    })
                })
            };
            let scene = self.scene.as_mut().unwrap();
            if let Some((x, y)) = self.pointer.take() {
                scene.pointer_move(x, y)?;
            }
            let target = texture.create_view(&Default::default());
            let mut encoder = self
                .display
                .device
                .create_command_encoder(&Default::default());
            let stats = scene
                .draw(
                    Frame {
                        target: &target,
                        encoder: &mut encoder,
                        size,
                        device: &self.display.device,
                        queue: &self.display.queue,
                        format,
                    },
                    self.start.elapsed().as_secs_f64() * 1000.,
                )
                .map_err(|e| format!("{}: {e}", path.display()))?;
            let drawn = acquire.map(|_| Instant::now());
            let submission = self.display.queue.submit([encoder.finish()]);
            if image.is_none() {
                self.pending_offscreen.submitted(submission);
            }
            let submitted = acquire.map(|_| Instant::now());
            self.display.check_device()?;
            #[cfg(windows)]
            let pixels = if blit {
                let pixels = tide3d_three::capture::readback(
                    &self.display.device,
                    &self.display.queue,
                    texture,
                    &|| {},
                )?;
                self.pending_offscreen.drained();
                self.window.pre_present_notify();
                self.display.present_blit(&pixels)?;
                Some(pixels)
            } else {
                None
            };
            #[cfg(not(windows))]
            let pixels: Option<Vec<u8>> = None;
            // Opt-in verification includes overlays and records which target was
            // sampled. Normal play never polls the probe or draws when hidden.
            if let Some(dir) = &self.record {
                let capture = tide3d_js::checkpoints::Capture {
                    texture,
                    surface: image.is_some(),
                    blit_pixels: pixels.as_deref(),
                    offscreen_frames: self.offscreen_frames,
                    pending: &mut self.pending_offscreen,
                };
                if capture.record(
                    &self.display.device,
                    &self.display.queue,
                    dir,
                    scene,
                    &stats,
                )? {
                    event_loop.exit();
                }
            }
            if let Some(frame) = image {
                let present = acquire.map(|_| Instant::now());
                self.window.pre_present_notify();
                self.display.queue.present(frame);
                #[cfg(windows)]
                self.display.after_present()?;
                #[cfg(windows)]
                drop(pending);
                if let (Some(a), Some(b), Some(c), Some(d), Some(e)) =
                    (acquire, acquired, drawn, submitted, present)
                {
                    let done = Instant::now();
                    let ms = |dt: Duration| dt.as_secs_f64() * 1000.;
                    self.timing.push([
                        ms(a - self.last_present.unwrap_or(a)),
                        ms(b - a),
                        ms(c - b),
                        ms(d - c),
                        ms(done - e),
                        f64::from(self.unavailable),
                    ]);
                    self.unavailable = 0;
                    self.last_present = Some(done);
                    if event_loop.exiting()
                        && let Some(dir) = &self.record
                    {
                        fs::write(
                            dir.join("surface-timing.json"),
                            serde_json::to_vec(&serde_json::json!({
                              "columns":["betweenMs","acquireMs","drawMs","submitMs","presentMs","unavailable"],
                              "rows":self.timing
                            }))?,
                        )?;
                    }
                }
            }
            self.display.check_device()?;
            if let Some(n) = remaining {
                *n -= 1;
                if let Some(probe) = &mut self.resize_probe {
                    #[cfg(windows)]
                    {
                        let actual = self.window.inner_size();
                        if (actual.width, actual.height) != size {
                            return Err("Presented extent differs from the native window".into());
                        }
                    }
                    probe.after_frame(&self.window, size, *n)?;
                }
                if *n == 0 {
                    self.display
                        .device
                        .poll(gpu::PollType::wait_indefinitely())?;
                    self.display.check_device()?;
                    println!(
                        "{} / {}x{} / {} draws / {} instances",
                        stats.path, size.0, size.1, stats.draws, stats.instances
                    );
                    event_loop.exit();
                    return Ok(());
                }
            }
            if self.next_draw.is_none() {
                self.window.request_redraw();
                // A coalesced redraw can leave a visible window waiting for
                // input indefinitely. Keep one fallback deadline. A normal
                // successful acquire replaces it every frame. Hidden play
                // still pauses and surface replays never step offscreen.
                if self.replay || self.record.is_none() {
                    self.next_draw = Some(Instant::now() + Duration::from_millis(250));
                }
            }
            Ok(())
        }
    }

    struct App {
        list: Scenes,
        physical_size: Option<PhysicalSize<u32>>,
        view: Option<View>,
        remaining: Option<u32>,
        result: Result<()>,
    }

    impl ApplicationHandler for App {
        fn resumed(&mut self, event_loop: &ActiveEventLoop) {
            if self.view.is_some() {
                return;
            }
            let attrs = Window::default_attributes()
                .with_title("Tide3D")
                .with_inner_size(LogicalSize::new(960., 600.));
            let attrs = match self.physical_size {
                Some(size) => attrs.with_inner_size(size),
                None => attrs,
            };
            // A surface replay must present a real drawable. An occluded macOS
            // window can stall acquisition indefinitely. Float only explicitly
            // requested recording windows, leaving interactive apps unchanged.
            let attrs = if env::var("TIDE_VIEW_FLOAT_REPLAY").as_deref() == Ok("1")
                && (env::var("TIDE_VIEW_SURFACE_REPLAY").as_deref() == Ok("1")
                    || env::var("TIDE_VIEW_WINDOW_REPLAY").as_deref() == Ok("1"))
                && env::var_os("TIDE_VIEW_RECORD").is_some()
            {
                attrs.with_window_level(winit::window::WindowLevel::AlwaysOnTop)
            } else {
                attrs
            };
            let open = || -> Result<View> {
                View::open(Arc::new(event_loop.create_window(attrs)?), self.remaining)
            };
            match open() {
                Ok(view) => self.view = Some(view),
                Err(e) => {
                    self.result = Err(e);
                    event_loop.exit();
                }
            }
        }

        fn about_to_wait(&mut self, event_loop: &ActiveEventLoop) {
            let Some(view) = self.view.as_mut() else {
                return;
            };
            if let Some(next) = view.next_draw
                && Instant::now() >= next
            {
                view.next_draw = None;
                if let Err(e) = view.draw(&self.list, &mut self.remaining, event_loop) {
                    self.result = Err(e);
                    event_loop.exit();
                    return;
                }
            }
            event_loop.set_control_flow(
                view.next_draw
                    .map_or(ControlFlow::Wait, ControlFlow::WaitUntil),
            );
        }

        fn suspended(&mut self, _: &ActiveEventLoop) {
            self.view = None;
        }

        fn window_event(&mut self, event_loop: &ActiveEventLoop, id: WindowId, event: WindowEvent) {
            let Some(view) = &mut self.view else {
                return;
            };
            if view.window.id() != id {
                return;
            }
            match event {
                WindowEvent::CloseRequested => event_loop.exit(),
                // A replay owns its own input edges. Window activation during
                // launch must not cancel a key held by the recorded player.
                WindowEvent::KeyboardInput { .. }
                | WindowEvent::Focused(_)
                | WindowEvent::CursorMoved { .. }
                | WindowEvent::CursorLeft { .. }
                | WindowEvent::MouseInput { .. }
                    if view.replay => {}
                WindowEvent::KeyboardInput {
                    event,
                    is_synthetic: false,
                    ..
                } if !event.repeat => {
                    let PhysicalKey::Code(code) = event.physical_key else {
                        return;
                    };
                    let pressed = event.state == ElementState::Pressed;
                    if code == KeyCode::Escape
                        && pressed
                        && !view.scene.as_ref().is_some_and(NativeScene::handles_escape)
                    {
                        return event_loop.exit();
                    }
                    let n = self.list.files.len();
                    if n == 1
                        && let Some(scene) = view.scene.as_ref().filter(|scene| scene.is_game())
                    {
                        if let Err(e) = scene.keyboard(&format!("{code:?}"), pressed) {
                            self.result = Err(e.into());
                            event_loop.exit();
                        }
                        return;
                    }
                    if !pressed {
                        return;
                    }
                    self.list.index = match code {
                        KeyCode::ArrowLeft => (self.list.index + n - 1) % n,
                        KeyCode::ArrowRight => (self.list.index + 1) % n,
                        KeyCode::KeyR => self.list.index,
                        _ => return,
                    };
                    view.scene = None;
                    view.pointer = None;
                    view.window.request_redraw();
                }
                WindowEvent::Focused(false) => {
                    view.dragging = false;
                    if let Some(scene) = &view.scene
                        && let Err(e) = scene.blur()
                    {
                        self.result = Err(e.into());
                        event_loop.exit();
                    }
                }
                WindowEvent::CursorMoved { position, .. } => {
                    view.cursor = Some((position.x, position.y));
                    view.pointer = view.cursor;
                }
                WindowEvent::CursorLeft { .. } => {
                    // A release outside the window need not reach winit.
                    let cursor = view.cursor.take();
                    if std::mem::take(&mut view.dragging)
                        && let (Some((x, y)), Some(scene)) = (cursor, &view.scene)
                        && let Err(e) = scene.pointer_cancel(x, y)
                    {
                        self.result = Err(e.into());
                        event_loop.exit();
                    }
                }
                WindowEvent::MouseInput {
                    state,
                    button: MouseButton::Left,
                    ..
                } => {
                    view.dragging = state == ElementState::Pressed && view.cursor.is_some();
                    if let (Some((x, y)), Some(scene)) = (view.cursor, &view.scene)
                        && let Err(e) = scene.pointer_button(x, y, view.dragging)
                    {
                        self.result = Err(e.into());
                        event_loop.exit();
                    }
                }
                WindowEvent::Occluded(hidden) => {
                    view.hidden = hidden;
                    if hidden {
                        view.next_draw = view.record.is_some().then(Instant::now);
                    } else {
                        view.next_draw = Some(Instant::now() + Duration::from_millis(250));
                        view.window.request_redraw();
                    }
                }
                WindowEvent::Resized(_) => view.window.request_redraw(),
                WindowEvent::RedrawRequested => {
                    if let Err(e) = view.draw(&self.list, &mut self.remaining, event_loop) {
                        self.result = Err(e);
                        event_loop.exit();
                    }
                }
                _ => {}
            }
        }
    }

    pub(super) fn run() -> Result<()> {
        let mut args = env::args().skip(1);
        let root = args.next().unwrap_or_else(|| "target/three-native".into());
        if matches!(root.as_str(), "-h" | "--help") {
            println!("{USAGE}");
            return Ok(());
        }
        let start = args.next();
        if args.next().is_some() {
            return Err(USAGE.into());
        }
        let remaining = env::var("TIDE_FRAME_LIMIT")
            .ok()
            .map(|s| s.parse::<u32>())
            .transpose()?;
        if remaining == Some(0) {
            return Err("TIDE_FRAME_LIMIT must be positive".into());
        }
        // Optionally match the physical pixel size of a Web comparison.
        // Normal interactive windows keep the existing logical size.
        let physical_size = env::var("TIDE_VIEW_SIZE")
            .ok()
            .map(|s| -> Result<_> {
                let (w, h) = s
                    .split_once('x')
                    .ok_or("Expected TIDE_VIEW_SIZE=WIDTHxHEIGHT")?;
                let size = PhysicalSize::new(w.parse::<u32>()?, h.parse::<u32>()?);
                if size.width == 0 || size.height == 0 {
                    return Err("Expected nonzero TIDE_VIEW_SIZE dimensions".into());
                }
                Ok(size)
            })
            .transpose()?;
        let mut app = App {
            physical_size,
            list: Scenes::open(Path::new(&root), start.as_deref())?,
            view: None,
            remaining,
            result: Ok(()),
        };
        EventLoop::new()?.run_app(&mut app)?;
        app.result?;
        if app.remaining.is_some_and(|n| n > 0) {
            return Err("Closed before the frame limit".into());
        }
        Ok(())
    }
}
