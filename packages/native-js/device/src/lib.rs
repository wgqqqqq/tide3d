//! Worker-thread output. Buffer format is fixed to 48 kHz interleaved stereo.
//! No borrowed buffer or Rust callback may escape into an asynchronous API.
#![cfg(any(target_os = "macos", target_os = "ios", target_os = "android"))]
use std::{ffi::c_void, ptr::NonNull};

unsafe extern "C" {
    fn tide_pcm_open() -> *mut c_void;
    fn tide_pcm_write(stream: *mut c_void, block: *const [f32; 2], frames: i32) -> bool;
    fn tide_pcm_close(stream: *mut c_void);
}

pub struct Output(NonNull<c_void>);
impl Output {
    pub fn open() -> Option<Self> {
        // SAFETY: The host allocates and initializes the stream or returns null.
        NonNull::new(unsafe { tide_pcm_open() }).map(Self)
    }

    pub fn write(&mut self, block: &[[f32; 2]]) -> bool {
        if block.is_empty() || block.len() > 480 {
            return false;
        }
        // SAFETY: We exclusively own a live stream. The function copies at most
        // 480 stereo frames synchronously, without retaining the source pointer.
        unsafe { tide_pcm_write(self.0.as_ptr(), block.as_ptr(), block.len() as i32) }
    }
}

impl Drop for Output {
    fn drop(&mut self) {
        // SAFETY: Only open() constructs an Output. There is exactly one owner.
        unsafe { tide_pcm_close(self.0.as_ptr()) }
    }
}
