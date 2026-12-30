//! Tide3D games on an Android NativeActivity or an iOS UIWindow.
//! Only the exported platform entry points require unmangled symbols.
#![deny(unsafe_op_in_unsafe_fn)]

#[cfg(all(
    feature = "expedition",
    not(any(feature = "compare", feature = "js", feature = "packet")),
    any(target_os = "ios", target_os = "android")
))]
#[cfg_attr(feature = "aurora", path = "../../aurora.rs")]
#[cfg_attr(not(feature = "aurora"), path = "../../expedition.rs")]
#[allow(dead_code)]
mod adventure;
#[cfg(all(
    not(feature = "expedition"),
    not(any(feature = "compare", feature = "js", feature = "packet")),
    any(target_os = "ios", target_os = "android")
))]
#[path = "../../common/mod.rs"]
mod common;
#[cfg(any(
    test,
    all(
        not(feature = "expedition"),
        not(any(feature = "compare", feature = "js", feature = "packet")),
        any(target_os = "ios", target_os = "android")
    )
))]
mod controls;
#[cfg(target_os = "android")]
mod emulator;
#[cfg(all(
    not(feature = "expedition"),
    not(any(feature = "compare", feature = "js", feature = "packet")),
    any(target_os = "ios", target_os = "android")
))]
#[path = "../../common/game.rs"]
#[allow(dead_code)] // The desktop and browser also use the replay API.
mod game;
#[cfg(all(test, not(any(target_os = "ios", target_os = "android"))))]
mod game_sample;
#[cfg(any(target_os = "ios", target_os = "android"))]
mod host;
#[cfg(any(target_os = "ios", target_os = "android"))]
#[cfg_attr(feature = "compare", path = "comparison.rs")]
#[cfg_attr(all(feature = "js", not(feature = "compare")), path = "javascript.rs")]
#[cfg_attr(
    all(feature = "packet", not(any(feature = "compare", feature = "js"))),
    path = "frozen.rs"
)]
mod session;

#[cfg(target_os = "android")]
// SAFETY: android-activity calls this single Rust ABI entry with AndroidApp.
#[unsafe(no_mangle)]
fn android_main(app: winit::platform::android::activity::AndroidApp) {
    use winit::{event_loop::EventLoop, platform::android::EventLoopBuilderExtAndroid};

    #[cfg(any(feature = "compare", feature = "js", feature = "packet"))]
    let session = session::Session::new(&app);
    #[cfg(not(any(feature = "compare", feature = "js", feature = "packet")))]
    let session = session::Session::new();
    let event_loop = EventLoop::builder().with_android_app(app).build();
    host::run(event_loop, session);
}

#[cfg(target_os = "ios")]
// SAFETY: ios/main.c calls this uniquely named, no-argument entry on the main thread.
#[unsafe(no_mangle)]
pub extern "C" fn tide3d_ios_main() {
    host::run(winit::event_loop::EventLoop::new(), session::Session::new());
}
