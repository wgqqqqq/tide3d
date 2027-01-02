//! Defer a title-bar maximize until the first new frame is painted. No
//! pointer to Rust data crosses the callback. GetWindowSubclass would
//! require a version 6 common-controls manifest, so keep the pending bit
//! on the HWND using the handle itself as a non-null sentinel.
use crate::drawable::parent;
use raw_window_handle::HasWindowHandle;
use std::{ptr::null, sync::Arc};
use windows_sys::Win32::{
    Foundation::{HWND, LPARAM, LRESULT, WPARAM},
    Graphics::Gdi::InvalidateRect,
    UI::{
        Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass},
        WindowsAndMessaging::{
            GetPropW, IsIconic, IsWindowVisible, IsZoomed, RemovePropW, SC_MAXIMIZE, SendMessageW,
            SetPropW, WM_NCDESTROY, WM_SHOWWINDOW, WM_SIZE, WM_SYSCOMMAND,
        },
    },
};

const ID: usize = 1;
const INSTALLED: *const u16 = windows_sys::core::w!("Tide3D.Adreno.Maximize");
const PENDING: *const u16 = windows_sys::core::w!("Tide3D.Adreno.Pending");

unsafe extern "system" fn on_command(
    hwnd: HWND,
    msg: u32,
    wp: WPARAM,
    lp: LPARAM,
    id: usize,
    _: usize,
) -> LRESULT {
    // SAFETY: comctl32 supplies the live HWND on its owning thread. The
    // callback never dereferences caller memory or reenters the renderer.
    unsafe {
        if msg == WM_NCDESTROY {
            RemovePropW(hwnd, PENDING);
            RemovePropW(hwnd, INSTALLED);
            RemoveWindowSubclass(hwnd, Some(on_command), id);
        } else if msg == WM_SYSCOMMAND
            && (wp & 0xfff0) == SC_MAXIMIZE as usize
            && IsWindowVisible(hwnd) != 0
            && IsIconic(hwnd) == 0
            && IsZoomed(hwnd) == 0
            && InvalidateRect(hwnd, null(), 0) != 0
            && SetPropW(hwnd, PENDING, hwnd) != 0
        {
            return 0;
        } else if matches!(msg, WM_SIZE | WM_SHOWWINDOW | WM_SYSCOMMAND) {
            // A newer command, minimize or independent resize takes priority.
            RemovePropW(hwnd, PENDING);
        }
        DefSubclassProc(hwnd, msg, wp, lp)
    }
}

/// The raw HWND keeps this guard thread-affine.
pub struct MaximizeHook<W> {
    hwnd: HWND,
    _owner: Arc<W>,
}

impl<W: HasWindowHandle> MaximizeHook<W> {
    pub fn install(window: Arc<W>) -> Option<Self> {
        let hwnd = parent(window.as_ref()).ok()?.hwnd.get() as HWND;
        // SAFETY: parent checked the owning thread. No borrowed data.
        unsafe {
            if !GetPropW(hwnd, INSTALLED).is_null() || SetPropW(hwnd, INSTALLED, hwnd) == 0 {
                return None;
            }
            if SetWindowSubclass(hwnd, Some(on_command), ID, 0) == 0 {
                RemovePropW(hwnd, INSTALLED);
                return None;
            }
        }
        Some(Self {
            hwnd,
            _owner: window,
        })
    }

    pub fn take(&self) -> bool {
        // SAFETY: thread-affine handle, kept alive by the retained parent.
        unsafe {
            GetPropW(self.hwnd, PENDING) == self.hwnd
                && RemovePropW(self.hwnd, PENDING) == self.hwnd
        }
    }
}

impl<W> Drop for MaximizeHook<W> {
    fn drop(&mut self) {
        // SAFETY: the retained owner outlives the callback registration.
        unsafe {
            RemoveWindowSubclass(self.hwnd, Some(on_command), ID);
            RemovePropW(self.hwnd, PENDING);
            RemovePropW(self.hwnd, INSTALLED);
        }
    }
}

/// Exercise the same system command as the caption button.
pub fn request_maximize(window: &impl HasWindowHandle) -> bool {
    let Ok(p) = parent(window) else { return false };
    let hwnd = p.hwnd.get() as HWND;
    // SAFETY: same-thread live window. SC_MAXIMIZE has no pointer payload.
    unsafe {
        if GetPropW(hwnd, INSTALLED) != hwnd {
            return false;
        }
        SendMessageW(hwnd, WM_SYSCOMMAND, SC_MAXIMIZE as usize, 0);
    }
    true
}
