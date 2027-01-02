//! A Windows Vulkan swapchain follows its HWND's client area. Keep two
//! fixed-size children so a maximize/restore doesn't resize either chain.
use super::{Display, Result, Target, configure_surface, gpu};
use std::{env, sync::Arc};
use tide3d_win32::{Drawable, maximized_size};
use winit::window::Window;

type Size = (u32, u32);

struct Layer {
    surface: gpu::Surface<'static>,
    child: Arc<Drawable<Window>>,
    size: Size,
}

impl Layer {
    fn new(
        instance: &gpu::Instance,
        device: &gpu::Device,
        window: &Arc<Window>,
        template: &gpu::SurfaceConfiguration,
        size: Size,
    ) -> Result<Self> {
        let child = Arc::new(Drawable::new(window.clone(), size)?);
        let surface = instance.create_surface(child.clone())?;
        let mut config = template.clone();
        (config.width, config.height) = size;
        configure_surface(device, &surface, &config)?;
        if env::var_os("TIDE_GPU_PROGRESS").is_some() {
            eprintln!("Prepared Adreno drawable: {}x{}", size.0, size.1);
        }
        Ok(Self {
            surface,
            child,
            size,
        })
    }
}

pub(super) struct Drawables {
    config: gpu::SurfaceConfiguration,
    active: Layer,
    spare: Option<Layer>,
    pending: bool,
}

impl Drawables {
    pub(super) fn open(display: &Display, window: &Arc<Window>, size: Size) -> Result<Self> {
        let Target::Surface(_, config) = &display.target else {
            return Err("Expected native surface".into());
        };
        let create = |size| Layer::new(&display.instance, &display.device, window, config, size);
        let active = create(size)?;
        // Cap speculative memory at a 1440p chain. Larger displays and
        // changed work areas populate the second slot on demand.
        let spare = maximized_size(window.as_ref())
            .filter(|&(w, h)| w > size.0 && h > size.1 && w.saturating_mul(h) <= 2560 * 1440)
            .and_then(|s| match create(s) {
                Ok(layer) => Some(layer),
                Err(error) => {
                    eprintln!("Cannot prepare maximized drawable: {error}");
                    None
                }
            });
        Ok(Self {
            config: config.clone(),
            active,
            spare,
            pending: true,
        })
    }

    pub(super) fn resize(
        &mut self,
        instance: &gpu::Instance,
        device: &gpu::Device,
        window: &Arc<Window>,
        size: Size,
    ) -> Result<()> {
        if let Some(spare) = self.spare.as_mut().filter(|s| s.size == size) {
            std::mem::swap(&mut self.active, spare);
            self.pending = true;
            if env::var_os("TIDE_GPU_PROGRESS").is_some() {
                eprintln!("Reusing Adreno drawable: {}x{}", size.0, size.1);
            }
            return Ok(());
        }
        // This also handles same-size retries after an invalid acquisition.
        self.replace(instance, device, window, size)
    }

    pub(super) fn replace(
        &mut self,
        instance: &gpu::Instance,
        device: &gpu::Device,
        window: &Arc<Window>,
        size: Size,
    ) -> Result<()> {
        device.poll(gpu::PollType::Wait {
            submission_index: None,
            timeout: Some(std::time::Duration::from_secs(5)),
        })?;
        self.spare = None;
        let next = Layer::new(instance, device, window, &self.config, size)?;
        let old = std::mem::replace(&mut self.active, next);
        if old.size != size {
            self.spare = Some(old);
        }
        self.pending = true;
        Ok(())
    }

    // Do not expose an unpainted window while waiting for the first present.
    pub(super) fn reveal(&mut self) -> Result<()> {
        if self.pending {
            self.active.child.show()?;
            if let Some(old) = &self.spare {
                old.child.hide();
            }
            self.pending = false;
        }
        Ok(())
    }

    pub(super) fn surface(&self) -> &gpu::Surface<'static> {
        &self.active.surface
    }

    pub(super) fn format(&self) -> gpu::TextureFormat {
        self.config.format
    }
}
