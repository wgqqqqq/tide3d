//! Keep the Win32 calls outside the safe desktop host.
#![cfg(windows)]

/// A failed query is unknown and must not disable native presentation.
pub fn session_id() -> std::io::Result<u32> {
    use windows_sys::Win32::System::RemoteDesktop::ProcessIdToSessionId;
    let mut id = 0;
    // SAFETY: pass our own process ID and a valid writable DWORD. The
    // synchronous query doesn't retain the pointer after it returns.
    if unsafe { ProcessIdToSessionId(std::process::id(), &mut id) } == 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(id)
}

#[test]
fn current_process_has_a_session() {
    session_id().unwrap();
}

mod drawable;
pub use drawable::{Drawable, maximized_size};

mod maximize;
pub use maximize::{MaximizeHook, request_maximize};
