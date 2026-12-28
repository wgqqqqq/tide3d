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
        time::Instant,
    };
    use tide3d::{
        Frame,
        wgpu::{self as gpu, CurrentSurfaceTexture as Image},
    };
    use tide3d_js::NativeScene;
    use winit::{
        application::ApplicationHandler,
        dpi::LogicalSize,
        event::{ElementState, WindowEvent},
        event_loop::{ActiveEventLoop, EventLoop},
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
        hidden: bool,
    }

    impl View {
        fn open(window: Arc<Window>) -> Result<Self> {
            let instance = gpu::Instance::default();
            let surface = instance.create_surface(window.clone())?;
            let adapter =
                pollster::block_on(instance.request_adapter(&gpu::RequestAdapterOptions {
                    compatible_surface: Some(&surface),
                    ..Default::default()
                }))?;
            let mut config = surface
                .get_default_config(&adapter, 1, 1)
                .ok_or("No surface configuration")?;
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
                hidden: false,
            })
        }

        fn draw(
            &mut self,
            list: &Scenes,
            remaining: &mut Option<u32>,
            event_loop: &ActiveEventLoop,
        ) -> Result<()> {
            let size = self.window.inner_size();
            let size = (size.width, size.height);
            if self.hidden || size.0 == 0 || size.1 == 0 {
                return Ok(());
            }
            if size != (self.config.width, self.config.height) {
                (self.config.width, self.config.height) = size;
                self.surface.configure(&self.device, &self.config);
            }
            let path = &list.files[list.index];
            if self.scene.is_none() {
                let js =
                    fs::read_to_string(path).map_err(|e| format!("{}: {e}", path.display()))?;
                let mut scene = NativeScene::new_with_storage(
                    &self.device,
                    &self.queue,
                    &js,
                    size.0,
                    size.1,
                    env::var_os("TIDE_SAVE_DIR").map(Into::into),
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
            let image = match self.surface.get_current_texture() {
                Image::Success(image) => image,
                Image::Suboptimal(image) => {
                    self.config.width = 0;
                    image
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
                Image::Occluded => return Ok(()),
                Image::Validation => return Err("Invalid presentation surface".into()),
            };
            let scene = self.scene.as_mut().unwrap();
            if let Some((x, y)) = self.pointer.take() {
                scene.pointer_move(x, y)?;
            }
            let target = image.texture.create_view(&Default::default());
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
            self.queue.submit([encoder.finish()]);
            self.window.pre_present_notify();
            self.queue.present(image);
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
            self.window.request_redraw();
            Ok(())
        }
    }

    struct App {
        list: Scenes,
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
                WindowEvent::KeyboardInput {
                    event,
                    is_synthetic: false,
                    ..
                } if !event.repeat => {
                    let PhysicalKey::Code(code) = event.physical_key else {
                        return;
                    };
                    let pressed = event.state == ElementState::Pressed;
                    if code == KeyCode::Escape && pressed {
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
                    if let Some(scene) = &view.scene
                        && let Err(e) = scene.blur()
                    {
                        self.result = Err(e.into());
                        event_loop.exit();
                    }
                }
                WindowEvent::CursorMoved { position, .. } => {
                    view.pointer = Some((position.x, position.y))
                }
                WindowEvent::Occluded(hidden) => {
                    view.hidden = hidden;
                    if !hidden {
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
        let mut app = App {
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
