# Tide3D on Android and iOS

One [native host](../examples/mobile/src/host.rs) runs the shared Rust games through winit. Android requests Vulkan through an arm64 NativeActivity. iOS requests Metal through UIKit. The [session](../examples/mobile/src/session.rs) retains the CPU simulation and creates a renderer for each new GPU device.

| Scene | Android | iOS simulator | Output stem |
| --- | --- | --- | --- |
| Aurora | `cargo tide build android aurora` | `cargo tide build ios aurora` | `TideAurora` |
| Forest trail | `cargo tide build android expedition` | `cargo tide build ios expedition` | `TideExpedition` |
| Three-buoy mission | `cargo tide build android` | `cargo tide build ios` | `TideIsland` |
| Free sailing | `cargo tide build android island` | `cargo tide build ios island` | `TideIsland` |

The build scripts also accept `TIDE_SCENE=aurora`, `expedition`, `mission` or `island`. Calling a script without this variable builds free sailing. The debug APK and simulator bundle go under `target/mobile/` with suffixes `-debug.apk` and `.app`. Aurora and Expedition use `dev.tide3d.aurora` and `dev.tide3d.expedition`, so you can install both alongside the original island. Free sailing and the buoy mission share `dev.tide3d.island`. The launch commands below show the island ID. Substitute the scene ID when launching either of the other apps.

## Character controls

[Expedition](../examples/expedition.rs) and [Aurora](../examples/aurora.rs) share [GameHost](platform.md), [GameLoop](../src/game.rs) and the standard scene renderer. Drag from the left half to walk. Extend the drag to sprint. On the right half, tap in the top quarter to reset. A tap lower down jumps in Expedition or waves in Aurora. Keep steering with one finger while tapping with another.

## Island controls

The [island simulation](../examples/common/game.rs) and the desktop and WebGPU examples use the same island JSON. In the mission, touch all three red-and-white buoys before returning to the pier. The buoys disappear as they are collected.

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

This runs the island gesture tests and checks all three mobile targets in all four modes. Run `cargo test -p tide3d --lib platform` for the shared input and lifecycle tests and `cargo run --example platform` for a deterministic replay. Linking and running use the separate commands below. The build scripts keep generated files under `target/mobile/`.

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

### Android emulator with host Vulkan

The comparison APK packages the four prepared GLBs from [the three.js benchmark](compare.md). It runs the same Rust scenes in a native landscape window. Tap the left third to cycle ticks 221, 90 and 420, the middle to play or pause, and the right third to change scenes. Changing scenes selects tick 221. Only preset captures read pixels back from the GPU.

Use an arm64 test AVD, put the SDK emulator and platform-tools directories on PATH, and open the AVD in a separate terminal. Replace the AVD name and serial with your own. A read-only run discards installed apps on exit.

```sh
emulator -list-avds
emulator -avd YOUR_AVD -read-only -no-snapshot -gpu host -no-boot-anim
```

```sh
adb devices
serial=emulator-5554
adb -s "$serial" shell getprop sys.boot_completed  # wait for 1
cargo tide bench examples
TIDE_ANDROID_EMULATOR=1 cargo tide build android compare
adb -s "$serial" install --no-incremental -r target/mobile/TideCompare-emulator.apk
adb -s "$serial" shell am start -n dev.tide3d.compare/android.app.NativeActivity
node tools/compare/android.mjs "$serial"
```

The last command restarts only the comparison app, sends taps to the emulator, exercises Home and resume and checks the same PID. It checks draw counts, instance counts and nine 768 × 512 RGBA8 captures against the browser run. The output under `target/compare-results/android` also includes full-window screenshots. The time spent sampling, transferring and decoding the captures is excluded from the browser benchmark.

The test flag enables three workarounds for Android Emulator 37.1 on Apple Silicon. It permits the adapter with a zero Vulkan conformance version, clears workgroup masks explicitly and stages a zero-valued timeline semaphore wait on GFXStream before queue submissions, including surface presentation. This last step avoids a driver crash observed with binary-only waits on a submit that also signals a timeline. The [helper](../examples/mobile/src/emulator.rs) checks Vulkan 1.2 and timeline support. The app still uses Vulkan for rendering and presentation. Recheck these workarounds when updating the emulator or wgpu.

The same flag builds `TideAurora-emulator.apk` with `cargo tide build android aurora`. Ordinary `cargo tide build android compare` creates `TideCompare-debug.apk` for an arm64 Vulkan device without these workarounds. Keep the emulator option off on physical devices.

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

For the [three comparison scenes](compare.md#four-platform-replay), prepare the GLBs with `cargo tide bench examples`. Reuse the booted simulator above.

```sh
cargo tide build ios compare
xcrun simctl install "$UDID" target/mobile/TideCompare.app
xcrun simctl launch "$UDID" dev.tide3d.compare
```

The host requests [optional iOS Metal features](driven.md#limits-and-counters). With indirect execution the automatic renderer can use GPU visibility on eligible workloads. The iOS 18.6 simulator tested here reports compute and vertex storage, but lacks indirect execution. Explicit GPU tests use fixed-size draws with a vertex mask. Automatic selection stays direct on this simulator. The hardware device target was checked by cross-compilation only.

The comparison app uses the same landscape controls on both mobile hosts. Tap the left third to cycle the reference frames, the middle to play or pause and the right third to switch scenes. Both comparison builds use optimized Rust. Android still uses a development signature and enables `run-as` for retrieving captures.

The bundle targets an arm64 simulator. For a physical iPhone, build the Rust static library for `aarch64-apple-ios`, use [main.c](../examples/mobile/ios/main.c) in a signed iOS application target and link that target to the device library and the frameworks listed in [build-ios.sh](../examples/mobile/build-ios.sh). Physical deployment needs the app owner's provisioning and signing setup.

## Repeatable simulator check

Build a simulator bundle first, then run `sh examples/mobile/smoke-ios.sh TideExpedition`. Substitute `TideAurora` or `TideIsland` to check another build. The script creates a disposable iPhone 16 on iOS 18.6 and deletes it on exit. Override `TIDE_IOS_DEVICE` and `TIDE_IOS_RUNTIME` with installed CoreSimulator identifiers if necessary.

The check waits for the first submitted frame, opens Calendar on that temporary simulator, returns to Tide3D and verifies that the same process presents through a new GPU view. It leaves logs and two screenshots under `target/mobile/`. Inspect the screenshots for visual defects. The script does not simulate touch or compare pixels.

## Lifecycle checks

[The host](../examples/mobile/src/host.rs) creates a surface on the first redraw after resume and drops the GPU and window handles on suspension. Game state stays in CPU memory. Loss of focus and occlusion pause the frame loop, clear held controls and discard pending simulation time. Resizing discards any active drag and reconfigures the surface on the next nonzero frame. A lost device or surface requests a fresh GPU view. A full process restart begins a new game.

For a runtime check, steer away from the initial position, suspend while dragging and resume. Confirm the boat remains still at the new position. Rotate the display, orbit and pinch. Approach the pier from the east, then tap to reset. Record the actual GPU backend, OS, and whether the run used a simulator. Tests on physical devices are still needed for frame time, sustained temperature and memory pressure.

## First validation

An Apple Silicon Mac ran the app on an iPhone 16 simulator with iOS 18.6. Metal presented the island in a 1179 × 2556 BGRA8Unorm view. The simulator exposed a limit of 15 inter-stage shader variables. The host requests wgpu's downlevel limits with the adapter's resolution and alignment, allowing the same shader to run there.

The mission build also launched on a fresh iPhone 16 simulator with iOS 18.6. Metal displayed the island, boat and three buoys. The simulator check covered startup and the initial frame. On-device steering, docking, suspend and resume remain to be exercised.

The arm64 Android APK passed signature and 16 KiB alignment checks. The first island APK was checked at build time only. The three host-independent tests cover steering, pinching and cancellation, orbit, reset and input after resize. Gesture tests do not exercise the OS touch event pipeline.

## Character scene validation

Expedition launched on a fresh iPhone 16 simulator running iOS 18.6. The Metal device reported BGRA8Unorm. A screenshot showed the robot, bridge and tokens. After switching to Calendar and back, the same process acquired a new Metal view and displayed the scene again. The Android arm64 Expedition APK passed the signature and 16 KiB ZIP alignment checks. The Expedition APK has not been exercised on a physical Android device.

Aurora initially failed on the same simulator profile. The character palette needs six storage buffers per stage and the original downlevel profile requested four. The Aurora host now checks for six storage buffers and one uniform before opening the device. It retains the lower inter-stage limit. After this change Metal presented a 1179 × 2277 view showing the scout, crystals and star gate. This check covered the first frame before the portrait camera adjustment. The Android arm64 Aurora APK passed the same signature and 16 KiB ZIP alignment checks.

The Android 37.1 arm64 emulator with 16 KiB pages presented Aurora at 1080 × 2400 and the comparison viewer at 2400 × 1080 on Goldfish GFXStream (Apple M4). The [Android comparison](compare-android.json) covers three scenes, nine fixed frames, touch input and re-creating the Vulkan view after resume. These measurements cover rendering correctness on the emulator. Physical-device performance remains unverified.

The [headless replay](platform-report.json) exercises the action and timing path separately from native event delivery.
