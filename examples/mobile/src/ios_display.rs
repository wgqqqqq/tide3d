//! Optional presentation timestamps for the JS measurement host. The UIView
//! stays on the main thread. wgpu retains its CAMetalLayer for the surface.
use std::{ffi::c_void, ptr::NonNull};
use tide3d::wgpu as gpu;
use winit::{
    raw_window_handle::{HasWindowHandle, RawWindowHandle},
    window::Window,
};

unsafe extern "C" {
    fn tide3d_ios_attach_display(root: *mut c_void, layer: *mut *mut c_void) -> *mut c_void;
    fn tide3d_ios_read_display(
        handle: *mut c_void,
        out: *mut i64,
        capacity: usize,
        finish: i32,
    ) -> usize;
    fn tide3d_ios_detach_display(handle: *mut c_void);
}

pub struct Display {
    view: NonNull<c_void>,
    pub captured: bool,
}

impl Display {
    pub fn attach(
        instance: &gpu::Instance,
        window: &Window,
    ) -> Result<(Self, gpu::Surface<'static>), Box<dyn std::error::Error>> {
        let RawWindowHandle::UiKit(root) = window.window_handle()?.as_raw() else {
            return Err("Expected a UIKit window".into());
        };
        let mut layer = std::ptr::null_mut();
        // SAFETY: redraw supplies a live UIView on the UIKit thread. The
        // helper returns a retained view and its borrowed backing layer.
        let view = unsafe { tide3d_ios_attach_display(root.ui_view.as_ptr(), &mut layer) };
        let display = Self {
            view: NonNull::new(view).ok_or("Could not create the measurement view")?,
            captured: false,
        };
        if layer.is_null() {
            return Err("Missing measurement layer".into());
        }
        // SAFETY: ios/display.m creates a CAMetalLayer subclass. wgpu-hal's
        // Metal Surface::from_layer takes its own strong reference.
        let surface = unsafe {
            instance.create_surface_unsafe(gpu::SurfaceTargetUnsafe::CoreAnimationLayer(layer))?
        };
        Ok((display, surface))
    }

    pub fn read(&mut self, count: usize, finish: bool) -> (usize, Vec<i64>) {
        let mut stamps = vec![-1; count];
        // SAFETY: the helper copies exactly count timestamps or none, and
        // neither retains the destination nor uses it outside the lock.
        let acquired = unsafe {
            tide3d_ios_read_display(
                self.view.as_ptr(),
                stamps.as_mut_ptr(),
                count,
                i32::from(finish),
            )
        };
        self.captured = finish;
        if acquired != count {
            stamps.clear();
        }
        (acquired, stamps)
    }
}

impl Drop for Display {
    fn drop(&mut self) {
        // SAFETY: balance attach's retain once, on the same UIKit thread.
        unsafe { tide3d_ios_detach_display(self.view.as_ptr()) }
    }
}
