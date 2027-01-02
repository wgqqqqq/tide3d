//! Live desktop host for the same trusted bundles consumed by tide-js.
#![forbid(unsafe_code)]

#[cfg(any(target_arch = "wasm32", target_os = "ios", target_os = "android"))]
fn main() {}

#[cfg(not(any(target_arch = "wasm32", target_os = "ios", target_os = "android")))]
fn main() -> Result<(), Box<dyn std::error::Error>> {
    desktop::run()
}

#[cfg(not(any(target_arch = "wasm32", target_os = "ios", target_os = "android")))]
mod desktop {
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
        surface: gpu::Surface<'static>,
        config: gpu::SurfaceConfiguration,
        device: gpu::Device,
        queue: gpu::Queue,
        scene: Option<NativeScene>,
        start: Instant,
        pointer: Option<(f64, f64)>,
        cursor: Option<(f64, f64)>,
        dragging: bool,
        record: Option<PathBuf>,
        hidden: bool,
        surface_replay: bool,
        // Desktop capture only. A covered Metal window has no drawable.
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
        fn open(window: Arc<Window>) -> Result<Self> {
            let instance = tide3d_js::desktop_instance();
            let surface = instance.create_surface(window.clone())?;
            let adapter =
                pollster::block_on(instance.request_adapter(&gpu::RequestAdapterOptions {
                    compatible_surface: Some(&surface),
                    ..Default::default()
                }))?;
            let mut config = surface
                .get_default_config(&adapter, 1, 1)
                .ok_or("No surface configuration")?;
            let record = env::var_os("TIDE_VIEW_RECORD").map(PathBuf::from);
            if let Some(dir) = &record {
                if !surface
                    .get_capabilities(&adapter)
                    .usages
                    .contains(gpu::TextureUsages::COPY_SRC)
                {
                    return Err("This surface cannot capture presented frames".into());
                }
                fs::create_dir_all(dir)?;
                config.usage |= gpu::TextureUsages::COPY_SRC;
            }
            config.format = surface
                .get_capabilities(&adapter)
                .formats
                .into_iter()
                .find(|f| {
                    matches!(
                        f,
                        gpu::TextureFormat::Bgra8Unorm | gpu::TextureFormat::Rgba8Unorm
                    )
                })
                .ok_or("Expected a BGRA8 or RGBA8 display surface")?;
            // A zero width marks an unconfigured surface, including after resize.
            config.width = 0;
            let (device, queue) =
                pollster::block_on(adapter.request_device(&gpu::DeviceDescriptor {
                    required_features: tide3d::driven::optional_features(&adapter),
                    required_limits: gpu::Limits::default().using_resolution(adapter.limits()),
                    ..Default::default()
                }))?;
            let info = adapter.get_info();
            eprintln!("Tide3D / {} / {:?}", info.name, info.backend);
            if env::var_os("TIDE_GPU_PROGRESS").is_some() {
                eprintln!(
                    "Surface {config:?}, supported {:?}",
                    surface.get_capabilities(&adapter)
                );
                device.set_device_lost_callback(|reason, message| {
                    if reason != gpu::DeviceLostReason::Destroyed {
                        eprintln!("Graphics device lost ({reason:?}): {message}");
                    }
                });
            }
            window.request_redraw();
            Ok(Self {
                window,
                surface,
                config,
                device,
                queue,
                scene: None,
                start: Instant::now(),
                pointer: None,
                cursor: None,
                dragging: false,
                surface_replay: record.is_some()
                    && env::var("TIDE_VIEW_SURFACE_REPLAY").as_deref() == Ok("1"),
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
            let size = self.window.inner_size();
            let size = (size.width, size.height);
            if (self.hidden && self.record.is_none()) || size.0 == 0 || size.1 == 0 {
                return Ok(());
            }
            if size != (self.config.width, self.config.height) {
                (self.config.width, self.config.height) = size;
                self.surface.configure(&self.device, &self.config);
                if env::var_os("TIDE_GPU_PROGRESS").is_some() {
                    eprintln!("Configured {}x{}", size.0, size.1);
                    self.device.poll(gpu::PollType::Poll)?;
                }
                self.offscreen = None;
            }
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
                    &self.device,
                    &self.queue,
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
            let acquire = self.surface_replay.then(Instant::now);
            let image = if self.hidden {
                None
            } else {
                match self.surface.get_current_texture() {
                    Image::Success(image) => Some(image),
                    Image::Suboptimal(image) => {
                        self.config.width = 0;
                        Some(image)
                    }
                    Image::Outdated | Image::Timeout => {
                        self.config.width = 0;
                        self.window.request_redraw();
                        return Ok(());
                    }
                    Image::Lost => {
                        *self = Self::open(self.window.clone())?;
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
            };
            // A newly launched Mac window can be occluded while becoming visible.
            // Surface benchmarks must not advance the replay on offscreen frames.
            if image.is_none() && self.surface_replay {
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
                // Only covered recordings lack the surface's own backpressure.
                self.pending_offscreen.begin(&self.device)?;
                self.offscreen_frames += 1;
                self.next_draw = Some(Instant::now() + Duration::from_millis(17));
                self.offscreen.get_or_insert_with(|| {
                    self.device.create_texture(&gpu::TextureDescriptor {
                        label: Some("Covered window capture"),
                        size: gpu::Extent3d {
                            width: size.0,
                            height: size.1,
                            depth_or_array_layers: 1,
                        },
                        mip_level_count: 1,
                        sample_count: 1,
                        dimension: gpu::TextureDimension::D2,
                        format: self.config.format,
                        usage: self.config.usage,
                        view_formats: &[],
                    })
                })
            };
            let scene = self.scene.as_mut().unwrap();
            if let Some((x, y)) = self.pointer.take() {
                scene.pointer_move(x, y)?;
            }
            let target = texture.create_view(&Default::default());
            let mut encoder = self.device.create_command_encoder(&Default::default());
            let stats = scene
                .draw(
                    Frame {
                        target: &target,
                        encoder: &mut encoder,
                        size,
                        device: &self.device,
                        queue: &self.queue,
                        format: self.config.format,
                    },
                    self.start.elapsed().as_secs_f64() * 1000.,
                )
                .map_err(|e| format!("{}: {e}", path.display()))?;
            let drawn = acquire.map(|_| Instant::now());
            let submission = self.queue.submit([encoder.finish()]);
            if image.is_none() {
                self.pending_offscreen.submitted(submission);
            }
            let submitted = acquire.map(|_| Instant::now());
            // Opt-in verification includes overlays and records which target was
            // sampled. Normal play never polls the probe or draws when hidden.
            if let Some(dir) = &self.record {
                let capture = tide3d_js::checkpoints::Capture {
                    texture,
                    surface: image.is_some(),
                    offscreen_frames: self.offscreen_frames,
                    pending: &mut self.pending_offscreen,
                };
                if capture.record(&self.device, &self.queue, dir, scene, &stats)? {
                    event_loop.exit();
                }
            }
            if let Some(frame) = image {
                let present = acquire.map(|_| Instant::now());
                self.window.pre_present_notify();
                self.queue.present(frame);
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
            if let Some(n) = remaining {
                *n -= 1;
                if *n == 0 {
                    self.device.poll(gpu::PollType::wait_indefinitely())?;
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
                if self.surface_replay || self.record.is_none() {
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
                && env::var("TIDE_VIEW_SURFACE_REPLAY").as_deref() == Ok("1")
                && env::var_os("TIDE_VIEW_RECORD").is_some()
            {
                attrs.with_window_level(winit::window::WindowLevel::AlwaysOnTop)
            } else {
                attrs
            };
            let open =
                || -> Result<View> { View::open(Arc::new(event_loop.create_window(attrs)?)) };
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
                    if view.surface_replay => {}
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
