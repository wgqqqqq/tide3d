# Lighthouse Island on mobile

The native example uses a winit window and the [same Rust island simulation](../examples/common/game.rs) as the desktop and WebGPU examples. Android requests Vulkan through an arm64 NativeActivity. iOS requests Metal through UIKit. Each build embeds the island JSON and shaders.

Run `cargo tide build android` or `cargo tide build ios` for the three-buoy mission. Both use the toolchains described below. Touch all three red-and-white buoys before returning to the pier. The buoys disappear as they are collected. Append `island` to either command for free sailing. Calling the shell scripts directly retains free sailing by default. Set `TIDE_SCENE=mission` to switch them to the mission.

## Controls

- Drag from the left half and hold to steer. The starting point acts as the center of a virtual stick. Lift to stop.
- Drag horizontally from the right half to orbit. Pinch with two fingers to zoom. After a pinch, lift both fingers before steering.
- Touch with three fingers to reset. After docking, tap once to sail again.

These gestures work directly on the scene. The browser's HTML controls are specific to the web host.

## Check the Rust code

From the repository root, use a recent stable Rust toolchain.

```sh
rustup target add aarch64-apple-ios aarch64-apple-ios-sim aarch64-linux-android
sh tools/check-mobile.sh
```

This runs the host-independent gesture tests and checks all three mobile targets in both modes. Linking and running use the separate commands below. The build scripts keep generated files under `target/mobile/`.

## Android arm64

Install Android SDK Platform 35, Build Tools 36.0.0, NDK 27.2.12479018, a JDK, and the Rust Android target. The shell script looks for Android Studio's bundled JDK and the standard SDK location on macOS. Set `JAVA_HOME`, `ANDROID_HOME`, `ANDROID_NDK_HOME` or `ANDROID_BUILD_TOOLS` as needed. On Linux, point these variables at the local SDK and JDK. The script also uses the `zip` command.

```sh
sh examples/mobile/build-android.sh
```

The resulting `target/mobile/TideIsland-debug.apk` requires an arm64 Android 8.0+ environment with a suitable Vulkan 1.1 implementation. The linker and ZIP alignment flags support 16 KiB pages. The script creates a local development key, signs the APK and verifies its signature and zip alignment. Keep the disposable test key out of release builds.

To run on a chosen test device, replace the example serial with its ID from `adb devices`.

```sh
serial=emulator-5554
adb -s "$serial" install -r target/mobile/TideIsland-debug.apk
adb -s "$serial" shell am start -n dev.tide3d.island/android.app.NativeActivity
```

## iOS on an Apple Silicon Mac

Install Xcode and an iOS Simulator runtime. Set `DEVELOPER_DIR` if Xcode lives outside `/Applications/Xcode.app`. Use a specific simulator ID from the list below.

```sh
export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
sh examples/mobile/build-ios.sh
xcrun simctl list devices available
```

Set `UDID` to a test simulator's ID. Skip the boot command if that simulator is already running.

```sh
xcrun simctl boot "$UDID"
xcrun simctl bootstatus "$UDID"
xcrun simctl install "$UDID" target/mobile/TideIsland.app
xcrun simctl launch "$UDID" dev.tide3d.island
```

The bundle targets an arm64 simulator. For a physical iPhone, build the Rust static library for `aarch64-apple-ios`, use [main.c](../examples/mobile/ios/main.c) in a signed iOS application target and link that target to the device library and the frameworks listed in [build-ios.sh](../examples/mobile/build-ios.sh). Physical deployment needs the app owner's provisioning and signing setup.

## Lifecycle checks

[The host](../examples/mobile/src/host.rs) creates a surface on the first redraw after resume and drops the GPU and window handles on suspension. The island stays in CPU memory. Resizing discards any active drag and reconfigures the surface on the next nonzero frame. A lost device or surface requests a fresh GPU view. A full process restart begins a new game.

For a runtime check, steer away from the initial position, suspend while dragging and resume. Confirm the boat remains still at the new position. Rotate the display, orbit and pinch. Approach the pier from the east, then tap to reset. Record the actual GPU backend, OS, and whether the run used a simulator. Tests on physical devices are still needed for frame time, sustained temperature and memory pressure.

## First validation

An Apple Silicon Mac ran the app on an iPhone 16 simulator with iOS 18.6. Metal presented the island in a 1179 × 2556 BGRA8Unorm view. The simulator exposed a limit of 15 inter-stage shader variables. The host requests wgpu's downlevel limits with the adapter's resolution and alignment, allowing the same shader to run there.

The mission build also launched on a fresh iPhone 16 simulator with iOS 18.6. Metal displayed the island, boat and three buoys. The simulator check covered startup and the initial frame. On-device steering, docking, suspend and resume remain to be exercised.

The arm64 Android APK passed signature and 16 KiB alignment checks. The Android virtual device stayed offline during startup on the test Mac, so Vulkan presentation and Android touch input still need runtime verification. The three host-independent tests cover steering, pinching and cancellation, orbit, reset and input after resize. Gesture tests do not exercise the OS touch event pipeline.
