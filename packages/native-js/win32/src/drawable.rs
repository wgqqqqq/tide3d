//! Fixed-size Vulkan targets, owned by the event-loop thread. Only the
//! top-level winit window receives input and follows the desktop layout.
use raw_window_handle::{
    DisplayHandle, HandleError, HasDisplayHandle, HasWindowHandle, RawWindowHandle,
    Win32WindowHandle, WindowHandle,
};
use std::{io, num::NonZeroIsize, ptr::null_mut, sync::Arc};
use windows_sys::Win32::{
    Foundation::{ERROR_CLASS_ALREADY_EXISTS, GetLastError, HWND},
    Graphics::Gdi::{GetMonitorInfoW, MONITOR_DEFAULTTONEAREST, MONITORINFO, MonitorFromWindow},
    System::Threading::GetCurrentThreadId,
    UI::{
        HiDpi::{GetDpiForWindow, GetSystemMetricsForDpi},
        WindowsAndMessaging::{
            CreateWindowExW, DefWindowProcW, DestroyWindow, GetWindowThreadProcessId, HWND_TOP,
            RegisterClassW, SM_CYCAPTION, SW_HIDE, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE,
            SWP_SHOWWINDOW, SetWindowPos, ShowWindow, WNDCLASSW, WS_CHILD, WS_CLIPSIBLINGS,
            WS_DISABLED, WS_EX_NOACTIVATE, WS_EX_NOPARENTNOTIFY,
        },
    },
};

fn parent(window: &impl HasWindowHandle) -> io::Result<Win32WindowHandle> {
    let RawWindowHandle::Win32(handle) = window
        .window_handle()
        .map_err(|_| io::Error::other("Unavailable parent window"))?
        .as_raw()
    else {
        return Err(io::Error::other("Expected a Win32 window"));
    };
    // SAFETY: the borrowed parent is live. No process ID is requested.
    if unsafe {
        GetWindowThreadProcessId(handle.hwnd.get() as HWND, null_mut()) != GetCurrentThreadId()
    } {
        return Err(io::Error::other("Expected the window thread"));
    }
    Ok(handle)
}

/// Hint for an ordinary decorated window. The host always checks the
/// resulting client extent before using a preconfigured swapchain.
pub fn maximized_size(window: &impl HasWindowHandle) -> Option<(u32, u32)> {
    let hwnd = parent(window).ok()?.hwnd.get() as HWND;
    let mut info = MONITORINFO {
        cbSize: size_of::<MONITORINFO>() as u32,
        ..Default::default()
    };
    // SAFETY: live HWND; GetMonitorInfoW writes only the sized stack record.
    unsafe {
        let monitor = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
        if GetMonitorInfoW(monitor, &mut info) == 0 {
            return None;
        }
        let caption = GetSystemMetricsForDpi(SM_CYCAPTION, GetDpiForWindow(hwnd));
        let work = info.rcWork;
        Some((
            (work.right - work.left).try_into().ok()?,
            (work.bottom - work.top - caption).try_into().ok()?,
        ))
    }
}

pub struct Drawable<W> {
    _parent: Arc<W>,
    handle: NonZeroIsize,
    instance: NonZeroIsize,
    thread: std::thread::ThreadId,
}

impl<W: HasWindowHandle> Drawable<W> {
    pub fn new(window: Arc<W>, size: (u32, u32)) -> io::Result<Self> {
        let p = parent(window.as_ref())?;
        let instance = p
            .hinstance
            .ok_or_else(|| io::Error::other("Missing HINSTANCE"))?;
        let (Ok(width), Ok(height)) = (i32::try_from(size.0), i32::try_from(size.1)) else {
            return Err(io::Error::other("Invalid drawable extent"));
        };
        // A brushless class prevents background erases over Vulkan frames.
        let class = WNDCLASSW {
            lpfnWndProc: Some(DefWindowProcW),
            hInstance: instance.get() as _,
            lpszClassName: windows_sys::core::w!("Tide3D.VulkanDrawable"),
            ..Default::default()
        };
        // SAFETY: class name has static lifetime, DefWindowProcW handles all
        // messages. The parent belongs to this thread and is retained below.
        let hwnd = unsafe {
            if RegisterClassW(&class) == 0 && GetLastError() != ERROR_CLASS_ALREADY_EXISTS {
                return Err(io::Error::last_os_error());
            }
            CreateWindowExW(
                WS_EX_NOACTIVATE | WS_EX_NOPARENTNOTIFY,
                class.lpszClassName,
                null_mut(),
                WS_CHILD | WS_DISABLED | WS_CLIPSIBLINGS,
                0,
                0,
                width,
                height,
                p.hwnd.get() as HWND,
                null_mut(),
                class.hInstance,
                null_mut(),
            )
        };
        Ok(Self {
            _parent: window,
            handle: NonZeroIsize::new(hwnd as isize).ok_or_else(io::Error::last_os_error)?,
            instance,
            thread: std::thread::current().id(),
        })
    }
}

impl<W> Drawable<W> {
    pub fn show(&self) -> io::Result<()> {
        // SAFETY: owned child, unchanged position and extent, no activation.
        if unsafe {
            SetWindowPos(
                self.handle.get() as HWND,
                HWND_TOP,
                0,
                0,
                0,
                0,
                SWP_SHOWWINDOW | SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE,
            )
        } == 0
        {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }

    pub fn hide(&self) {
        // SAFETY: the child remains owned and can be shown again.
        unsafe {
            ShowWindow(self.handle.get() as HWND, SW_HIDE);
        }
    }
}

impl<W> HasDisplayHandle for Drawable<W> {
    fn display_handle(&self) -> Result<DisplayHandle<'_>, HandleError> {
        Ok(DisplayHandle::windows())
    }
}

impl<W> HasWindowHandle for Drawable<W> {
    fn window_handle(&self) -> Result<WindowHandle<'_>, HandleError> {
        if std::thread::current().id() != self.thread {
            return Err(HandleError::Unavailable);
        }
        let mut raw = Win32WindowHandle::new(self.handle);
        raw.hinstance = Some(self.instance);
        // SAFETY: only borrowed on the creating thread. wgpu retains an
        // Arc to this object until it has destroyed the Vulkan surface.
        Ok(unsafe { WindowHandle::borrow_raw(raw.into()) })
    }
}

impl<W> Drop for Drawable<W> {
    fn drop(&mut self) {
        if std::thread::current().id() == self.thread {
            // SAFETY: last owner, on the creating thread. On other threads
            // Windows will instead clean up the child with its parent.
            unsafe {
                DestroyWindow(self.handle.get() as HWND);
            }
        }
    }
}
