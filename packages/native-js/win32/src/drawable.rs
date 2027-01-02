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

pub(crate) fn parent(window: &impl HasWindowHandle) -> io::Result<Win32WindowHandle> {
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

#[cfg(test)]
mod tests {
    use super::*;
    use windows_sys::Win32::{
        Foundation::{POINT, RECT},
        Graphics::Gdi::ClientToScreen,
        System::LibraryLoader::GetModuleHandleW,
        UI::WindowsAndMessaging::{
            GWL_STYLE, GetClientRect, GetWindowLongW, HTCAPTION, IsWindow, IsZoomed, SW_MAXIMIZE,
            SWP_NOZORDER, SendMessageW, SetWindowPos, WM_NCHITTEST, WM_NCLBUTTONDBLCLK,
            WS_OVERLAPPEDWINDOW, WS_POPUP, WS_VISIBLE,
        },
    };

    fn test_parent(style: u32) -> Arc<Drawable<()>> {
        // SAFETY: use a regular DefWindowProc top-level window, not a STATIC
        // control, so hit testing and caption handling use the native frame.
        let (instance, hwnd) = unsafe {
            let instance = GetModuleHandleW(null_mut());
            let class = WNDCLASSW {
                lpfnWndProc: Some(DefWindowProcW),
                hInstance: instance,
                lpszClassName: windows_sys::core::w!("Tide3D.TestParent"),
                ..Default::default()
            };
            if RegisterClassW(&class) == 0 {
                assert_eq!(GetLastError(), ERROR_CLASS_ALREADY_EXISTS);
            }
            let hwnd = CreateWindowExW(
                0,
                class.lpszClassName,
                null_mut(),
                style,
                64,
                64,
                800,
                600,
                null_mut(),
                null_mut(),
                instance,
                null_mut(),
            );
            (instance, hwnd)
        };
        Arc::new(Drawable {
            _parent: Arc::new(()),
            handle: NonZeroIsize::new(hwnd as isize).unwrap(),
            instance: NonZeroIsize::new(instance as isize).unwrap(),
            thread: std::thread::current().id(),
        })
    }

    #[test]
    fn caption_double_click_defers_only_maximize_and_allows_restore() {
        let parent = test_parent(WS_OVERLAPPEDWINDOW);
        let hwnd = parent.handle.get() as HWND;
        let hook = crate::MaximizeHook::install(parent.clone()).unwrap();
        parent.show().unwrap();
        // SAFETY: same-thread test window. DefWindowProc handles the caption
        // hit and sends the system command, without synthesizing user input.
        unsafe {
            let double_click = || {
                // DefWindowProc also checks the screen point. Compute it
                // afresh for the normal and maximized non-client regions.
                let mut pt = POINT { x: 160, y: -12 };
                assert_ne!(ClientToScreen(hwnd, &mut pt), 0);
                let xy = ((pt.y as u16 as isize) << 16) | pt.x as u16 as isize;
                let hit = SendMessageW(hwnd, WM_NCHITTEST, 0, xy);
                assert_eq!(hit as u32, HTCAPTION);
                SendMessageW(hwnd, WM_NCLBUTTONDBLCLK, hit as usize, xy);
            };
            double_click();
            assert_eq!(IsZoomed(hwnd), 0);
            assert!(hook.take());
            ShowWindow(hwnd, SW_MAXIMIZE);
            assert_ne!(IsZoomed(hwnd), 0);
            double_click();
            assert_eq!(IsZoomed(hwnd), 0);
            assert!(!hook.take());
        }
    }

    #[test]
    fn children_stay_fixed_and_do_not_take_input() {
        let parent = test_parent(WS_POPUP);
        let hwnd = parent.handle.get() as HWND;
        let small = Drawable::new(parent.clone(), (800, 600)).unwrap();
        // Opted-in title-bar commands schedule one redraw. Another window
        // operation must cancel a pending request instead of fighting it.
        let hook = crate::MaximizeHook::install(parent.clone()).unwrap();
        parent.show().unwrap();
        assert!(crate::request_maximize(parent.as_ref()));
        assert!(hook.take());
        assert!(!hook.take());
        assert!(crate::request_maximize(parent.as_ref()));
        parent.hide();
        assert!(!hook.take());
        drop(hook);
        assert!(!crate::request_maximize(parent.as_ref()));
        let large = Drawable::new(parent, (1200, 800)).unwrap();
        small.show().unwrap();
        // SAFETY: the two children retain the parent. Only modify the parent's
        // size and read the children's styles/client rects on the same thread.
        unsafe {
            assert_ne!(
                SetWindowPos(
                    hwnd,
                    null_mut(),
                    0,
                    0,
                    1200,
                    800,
                    SWP_NOACTIVATE | SWP_NOZORDER
                ),
                0
            );
        }
        large.show().unwrap();
        small.hide();
        for (child, width, height, visible) in
            [(&small, 800, 600, false), (&large, 1200, 800, true)]
        {
            let mut rect = RECT::default();
            let raw = child.handle.get() as HWND;
            // SAFETY: raw is borrowed from the corresponding live child.
            let style = unsafe {
                assert_ne!(GetClientRect(raw, &mut rect), 0);
                GetWindowLongW(raw, GWL_STYLE) as u32
            };
            assert_eq!((rect.right, rect.bottom), (width, height));
            assert_ne!(style & WS_DISABLED, 0);
            assert_eq!(style & WS_VISIBLE != 0, visible);
        }
        drop(large);
        // SAFETY: IsWindow accepts a potentially invalid handle for inspection.
        assert_ne!(unsafe { IsWindow(hwnd) }, 0);
        drop(small);
        // SAFETY: the last reference to the parent was just released.
        assert_eq!(unsafe { IsWindow(hwnd) }, 0);
    }
}
