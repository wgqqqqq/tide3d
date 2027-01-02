//! Present normal frames directly to the winit HWND. Its last frame remains
//! the window background while the new maximized frame is in flight. Using
//! two hidden/shown children instead exposes the unpainted parent on Win32.
use super::{Result, configure_surface, gpu};
use std::{env, sync::Arc, time::Duration};
use tide3d_win32::Drawable;
use winit::window::Window;

pub(super) struct Maximized {
    surface: gpu::Surface<'static>,
    child: Arc<Drawable<Window>>,
    size: (u32, u32),
    active: bool,
    visible: bool,
}

impl Maximized {
    pub(super) fn new(
        instance: &gpu::Instance,
        device: &gpu::Device,
        window: &Arc<Window>,
        template: &gpu::SurfaceConfiguration,
        size: (u32, u32),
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
            active: false,
            visible: false,
        })
    }

    pub(super) fn surface(&self) -> Option<&gpu::Surface<'static>> {
        self.active.then_some(&self.surface)
    }

    // A same-size retry after an acquisition failure must not select the
    // failing chain again. Rebuild it through the existing recovery path.
    pub(super) fn switch(&mut self, normal: (u32, u32), size: (u32, u32)) -> bool {
        let next = if self.active { normal } else { self.size };
        if next != size {
            return false;
        }
        self.active = !self.active;
        if env::var_os("TIDE_GPU_PROGRESS").is_some() {
            eprintln!("Reusing Adreno drawable: {}x{}", size.0, size.1);
        }
        true
    }

    pub(super) fn reveal(&mut self, device: &gpu::Device) -> Result<()> {
        if self.visible == self.active {
            return Ok(());
        }
        // Present enqueues work. Don't show pixels left over from a previous
        // camera while this switch's first frame is still rendering. Only
        // drain on a switch, never in the steady-state presentation loop.
        device.poll(gpu::PollType::Wait {
            submission_index: None,
            timeout: Some(Duration::from_secs(5)),
        })?;
        if self.active {
            self.child.show()?;
        } else {
            self.child.hide();
        }
        self.visible = self.active;
        Ok(())
    }
}
