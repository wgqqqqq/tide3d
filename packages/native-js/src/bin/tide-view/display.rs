//! Window presentation. Never give the scene a device rejected during
//! swapchain setup. A Windows service desktop may allow GPU rendering but
//! refuse to create a swapchain for its HWND.
use std::{
    env,
    sync::{Arc, OnceLock},
};
use tide3d::wgpu as gpu;
use winit::window::Window;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

#[cfg(windows)]
#[path = "adreno.rs"]
mod adreno;

enum Target {
    #[cfg(windows)]
    Adreno(Box<adreno::Drawables>),
    Surface(gpu::Surface<'static>, gpu::SurfaceConfiguration),
    #[cfg(windows)]
    Blit(softbuffer::Surface<Arc<Window>, Arc<Window>>),
}

pub struct Display {
    instance: gpu::Instance,
    target: Target,
    replace_on_resize: bool,
    pub device: gpu::Device,
    pub queue: gpu::Queue,
    lost: Arc<OnceLock<String>>,
}

// Vulkan's Qualcomm vendor ID (also used by wgpu-hal). Some Windows
// adapters report a PCI vendor ID instead, so also recognize Adreno by name.
fn adreno_vulkan(backend: gpu::Backend, vendor: u32, name: &str) -> bool {
    backend == gpu::Backend::Vulkan && (vendor == 0x5143 || name.contains("Adreno"))
}

impl Display {
    pub fn open(
        window: &Arc<Window>,
        size: (u32, u32),
        capture: bool,
        strict: bool,
    ) -> Result<Self> {
        #[cfg(windows)]
        let mode = env::var("TIDE_VIEW_PRESENT").unwrap_or_else(|_| "auto".into());
        #[cfg(windows)]
        match mode.as_str() {
            "blit" if strict => return Err("A surface replay requires native presentation".into()),
            "blit" => return Self::blit(window, size),
            // Session 0 hosts services without an interactive desktop.
            // Attempting to configure a Vulkan swapchain there can invalidate
            // a working device. Keep explicit surface probes strict.
            "auto" if !strict && matches!(tide3d_win32::session_id(), Ok(0)) => {
                eprintln!("Windows session 0: skipping swapchain initialization");
                return Self::blit(window, size);
            }
            "surface" | "auto" => {}
            _ => return Err("Expected TIDE_VIEW_PRESENT=auto, surface or blit".into()),
        }
        #[cfg(not(windows))]
        let _ = strict;

        let instance = tide3d_js::desktop_instance();
        let surface = instance.create_surface(window.clone())?;
        let adapter = pollster::block_on(instance.request_adapter(&gpu::RequestAdapterOptions {
            compatible_surface: Some(&surface),
            ..Default::default()
        }))?;
        let mut config = surface
            .get_default_config(&adapter, size.0, size.1)
            .ok_or("No surface configuration")?;
        let caps = surface.get_capabilities(&adapter);
        if capture {
            if !caps.usages.contains(gpu::TextureUsages::COPY_SRC) {
                return Err("This surface cannot capture presented frames".into());
            }
            config.usage |= gpu::TextureUsages::COPY_SRC;
        }
        config.format = caps
            .formats
            .iter()
            .copied()
            .find(|f| {
                matches!(
                    f,
                    gpu::TextureFormat::Bgra8Unorm | gpu::TextureFormat::Rgba8Unorm
                )
            })
            .ok_or("Expected a BGRA8 or RGBA8 display surface")?;
        // Windows' first advertised mode can be Immediate or Mailbox.
        // FIFO is the portable choice for both Vulkan and DXGI.
        #[cfg(windows)]
        {
            config.present_mode = gpu::PresentMode::Fifo;
        }
        if env::var_os("TIDE_GPU_PROGRESS").is_some() {
            eprintln!("Surface {config:?}, supported {caps:?}");
        }
        let mut display = Self::new(instance, adapter, Target::Surface(surface, config))?;
        #[cfg(windows)]
        if display.replace_on_resize {
            match adreno::Drawables::open(&display, window, size) {
                Ok(pair) => display.target = Target::Adreno(Box::new(pair)),
                Err(error) => {
                    display.check_device()?;
                    eprintln!("Fixed drawables unavailable: {error}. Using surface replacement.");
                }
            }
        }
        let configured = display.configure(size);
        #[cfg(windows)]
        if let Err(error) = &configured
            && !strict
            && mode == "auto"
        {
            eprintln!("Swapchain startup failed: {error}. Retrying with a fresh GPU device.");
            drop(display);
            return Self::blit(window, size);
        }
        configured?;
        eprintln!("Presentation: wgpu-surface");
        Ok(display)
    }

    fn new(instance: gpu::Instance, adapter: gpu::Adapter, target: Target) -> Result<Self> {
        let (device, queue) = pollster::block_on(adapter.request_device(&gpu::DeviceDescriptor {
            required_features: tide3d::driven::optional_features(&adapter),
            required_limits: gpu::Limits::default().using_resolution(adapter.limits()),
            ..Default::default()
        }))?;
        let info = adapter.get_info();
        let replace_on_resize =
            cfg!(windows) && adreno_vulkan(info.backend, info.vendor, &info.name);
        eprintln!("Tide3D / {} / {:?}", info.name, info.backend);
        if env::var_os("TIDE_GPU_PROGRESS").is_some() {
            eprintln!("Graphics driver: {}", info.driver);
        }
        let lost = Arc::new(OnceLock::new());
        let signal = lost.clone();
        device.set_device_lost_callback(move |reason, message| {
            if reason != gpu::DeviceLostReason::Destroyed {
                let _ = signal.set(format!("Graphics device lost ({reason:?}): {message}"));
            }
        });
        Ok(Self {
            instance,
            target,
            replace_on_resize,
            device,
            queue,
            lost,
        })
    }

    pub fn check_device(&self) -> Result<()> {
        if let Some(message) = self.lost.get() {
            return Err(message.clone().into());
        }
        Ok(())
    }

    pub fn resize(&mut self, window: &Arc<Window>, size: (u32, u32)) -> Result<()> {
        #[cfg(windows)]
        if let Target::Adreno(pair) = &mut self.target {
            pair.resize(&self.instance, &self.device, window, size)?;
            return self.check_device();
        }
        // On Windows Adreno an in-place Vulkan resize can leave alternating
        // corrupt frames after maximize, even when every acquire succeeds.
        // Only replace a resized surface, not an initial configure, same-size
        // retry, or Win32 blit. Keep the device, scene and input intact.
        if self.replace_on_resize
            && matches!(&self.target, Target::Surface(_, c) if (c.width, c.height) != size)
        {
            // Release completed submissions' references to the old images
            // before dropping the surface. No wait in the normal draw path.
            self.device.poll(gpu::PollType::Wait {
                submission_index: None,
                timeout: Some(std::time::Duration::from_secs(5)),
            })?;
            if env::var_os("TIDE_GPU_PROGRESS").is_some() {
                eprintln!("Replacing Adreno Vulkan surface: {}x{}", size.0, size.1);
            }
            return self.recreate_surface(window, size);
        }
        self.configure(size)
    }

    fn configure(&mut self, size: (u32, u32)) -> Result<()> {
        match &mut self.target {
            Target::Surface(surface, config) => {
                (config.width, config.height) = size;
                configure_surface(&self.device, surface, config)?;
            }
            #[cfg(windows)]
            Target::Adreno(_) => {} // Both fixed surfaces are configured on creation.
            #[cfg(windows)]
            Target::Blit(surface) => surface.resize(size.0.try_into()?, size.1.try_into()?)?,
        }
        self.check_device()
    }

    #[cfg(windows)]
    pub fn after_present(&mut self) -> Result<()> {
        if let Target::Adreno(pair) = &mut self.target {
            pair.reveal()?;
        }
        Ok(())
    }

    // Recreate only the lost surface. Reopening the view here would silently
    // reset the game and discard its input and replay history.
    pub fn recreate_surface(&mut self, window: &Arc<Window>, size: (u32, u32)) -> Result<()> {
        self.check_device()?;
        match &mut self.target {
            Target::Surface(surface, _) => {
                *surface = self.instance.create_surface(window.clone())?
            }
            #[cfg(windows)]
            Target::Adreno(pair) => {
                pair.replace(&self.instance, &self.device, window, size)?;
                return self.check_device();
            }
            #[cfg(windows)]
            Target::Blit(_) => return Err("No swapchain to recreate".into()),
        }
        self.configure(size)
    }

    pub fn format(&self) -> gpu::TextureFormat {
        match &self.target {
            Target::Surface(_, config) => config.format,
            #[cfg(windows)]
            Target::Adreno(pair) => pair.format(),
            #[cfg(windows)]
            Target::Blit(_) => tide3d_three::capture::FORMAT,
        }
    }

    pub fn surface(&self) -> Option<&gpu::Surface<'static>> {
        match &self.target {
            Target::Surface(surface, _) => Some(surface),
            #[cfg(windows)]
            Target::Adreno(pair) => Some(pair.surface()),
            #[cfg(windows)]
            Target::Blit(_) => None,
        }
    }

    #[cfg(windows)]
    fn blit(window: &Arc<Window>, size: (u32, u32)) -> Result<Self> {
        let context = softbuffer::Context::new(window.clone())?;
        let surface = softbuffer::Surface::new(&context, window.clone())?;
        let instance = tide3d_js::desktop_instance();
        let adapter = pollster::block_on(instance.request_adapter(&Default::default()))?;
        let mut display = Self::new(instance, adapter, Target::Blit(surface))?;
        display.configure(size)?;
        eprintln!("Presentation: win32-blit (GPU readback, no swapchain)");
        Ok(display)
    }

    #[cfg(windows)]
    pub fn present_blit(&mut self, rgba: &[u8]) -> Result<()> {
        let Target::Blit(surface) = &mut self.target else {
            return Err("No Win32 blit target".into());
        };
        let mut buffer = surface.buffer_mut()?;
        if buffer.len() * 4 != rgba.len() {
            return Err("Win32 blit size mismatch".into());
        }
        for (dest, &[r, g, b, _]) in buffer.iter_mut().zip(rgba.as_chunks::<4>().0) {
            *dest = u32::from_be_bytes([0, r, g, b]);
        }
        buffer.present()?;
        Ok(())
    }
}

fn configure_surface(
    device: &gpu::Device,
    surface: &gpu::Surface<'_>,
    config: &gpu::SurfaceConfiguration,
) -> Result<()> {
    let size = (config.width, config.height);
    let validation = device.push_error_scope(gpu::ErrorFilter::Validation);
    let internal = device.push_error_scope(gpu::ErrorFilter::Internal);
    surface.configure(device, config);
    let internal = pollster::block_on(internal.pop());
    let validation = pollster::block_on(validation.pop());
    device.poll(gpu::PollType::Poll)?;
    if let Some(error) = internal.or(validation) {
        return Err(format!("Cannot configure {}x{} swapchain: {error}", size.0, size.1).into());
    }

    Ok(())
}

#[test]
fn resize_workaround_is_specific_to_qualcomm_vulkan() {
    use gpu::Backend::{Dx12, Vulkan};
    assert!(adreno_vulkan(Vulkan, 0x5143, "Qualcomm"));
    assert!(adreno_vulkan(Vulkan, 0, "Qualcomm(R) Adreno(TM) X2-90 GPU"));
    assert!(!adreno_vulkan(Dx12, 0x5143, "Adreno"));
    assert!(!adreno_vulkan(Vulkan, 0x10de, "Other GPU"));
}
