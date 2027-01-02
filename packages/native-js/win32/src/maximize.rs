//! Postpone a title-bar maximize just long enough to paint the destination.
//! No Rust pointer crosses the window procedure. The subclass reference is a
//! single pending bit, owned and read only on the event-loop thread.
use crate::drawable::parent;
use raw_window_handle::HasWindowHandle;
use std::{marker::PhantomData, ptr::null, rc::Rc};
use windows_sys::Win32::{
    Foundation::{HWND, LPARAM, LRESULT, WPARAM},
    Graphics::Gdi::InvalidateRect,
    UI::{
        Shell::{DefSubclassProc, GetWindowSubclass, RemoveWindowSubclass, SetWindowSubclass},
        WindowsAndMessaging::{
            IsIconic, IsWindowVisible, IsZoomed, SC_MAXIMIZE, SendMessageW, WM_NCDESTROY,
            WM_SHOWWINDOW, WM_SIZE, WM_SYSCOMMAND,
        },
    },
};

const ID: usize = 1;
unsafe extern "system" fn on_command(
    hwnd: HWND,
    msg: u32,
    wp: WPARAM,
    lp: LPARAM,
    id: usize,
    pending: usize,
) -> LRESULT {
    // SAFETY: comctl32 supplies the live HWND on its owning thread. The
    // callback never dereferences caller memory or reenters the renderer.
    unsafe {
        if msg == WM_NCDESTROY {
            RemoveWindowSubclass(hwnd, Some(on_command), id);
        } else if msg == WM_SYSCOMMAND
            && (wp & 0xfff0) == SC_MAXIMIZE as usize
            && IsWindowVisible(hwnd) != 0
            && IsIconic(hwnd) == 0
            && IsZoomed(hwnd) == 0
            && InvalidateRect(hwnd, null(), 0) != 0
            && SetWindowSubclass(hwnd, Some(on_command), id, 1) != 0
        {
            return 0;
        } else if pending != 0 && matches!(msg, WM_SIZE | WM_SHOWWINDOW | WM_SYSCOMMAND) {
            // A newer command, minimize or independent resize takes priority.
            SetWindowSubclass(hwnd, Some(on_command), id, 0);
        }
        DefSubclassProc(hwnd, msg, wp, lp)
    }
}

/// The window is kept alive by the caller's drawable. No cross-thread access.
pub struct MaximizeHook(HWND, PhantomData<Rc<()>>);

impl MaximizeHook {
    pub fn install(window: &impl HasWindowHandle) -> Option<Self> {
        let hwnd = parent(window).ok()?.hwnd.get() as HWND;
        // SAFETY: parent() checked the owning thread. No borrowed data.
        unsafe {
            (SetWindowSubclass(hwnd, Some(on_command), ID, 0) != 0)
                .then_some(Self(hwnd, PhantomData))
        }
    }

    pub fn take(&self) -> bool {
        let mut pending = 0;
        // SAFETY: thread-affine handle, and the output is a single usize.
        unsafe {
            GetWindowSubclass(self.0, Some(on_command), ID, &mut pending) != 0
                && pending != 0
                && SetWindowSubclass(self.0, Some(on_command), ID, 0) != 0
        }
    }
}

impl Drop for MaximizeHook {
    fn drop(&mut self) {
        // SAFETY: removing an absent subclass is harmless after WM_NCDESTROY.
        unsafe {
            RemoveWindowSubclass(self.0, Some(on_command), ID);
        }
    }
}

/// Exercise the real system command for probes on an opted-in window.
pub fn request_maximize(window: &impl HasWindowHandle) -> bool {
    let Ok(p) = parent(window) else { return false };
    let hwnd = p.hwnd.get() as HWND;
    let mut state = 0;
    // SAFETY: same-thread live window. SC_MAXIMIZE has no pointer payload.
    unsafe {
        if GetWindowSubclass(hwnd, Some(on_command), ID, &mut state) == 0 {
            return false;
        }
        SendMessageW(hwnd, WM_SYSCOMMAND, SC_MAXIMIZE as usize, 0);
    }
    true
}
