# Running the same scene on iOS and Android

The `js` feature runs trusted, bundled scripts in QuickJS, directly on the existing Tide3D mobile host. It uses a Metal surface on iOS and a Vulkan surface on Android. Both packages have the application ID `dev.tide3d.js`, separate from the previous games and benchmarks.

Run from the repository root. Use the existing Tide3D mobile toolchains, Node and esbuild. Mobile builds generate QuickJS bindings with libclang, the iOS SDK or the Android NDK. The build scripts select the SDK for each target.

```sh
node tools/three/native/bundle.mjs
TIDE_SCENE=js sh examples/mobile/build-ios.sh
TIDE_SCENE=js TIDE_ANDROID_EMULATOR=1 sh examples/mobile/build-android.sh
```

These builds package the same `target/three-native/manifest.json` and JavaScript bundles. Rebuild both apps when the scene scripts change. `target/mobile/TideThree.app` targets the arm64 simulator. `target/mobile/TideThree-emulator.apk` is a locally signed, debuggable emulator package with optimized Rust code. Omit `TIDE_ANDROID_EMULATOR` for a device build. Never ship the emulator override.

Choose an already booted simulator ID from `xcrun simctl list devices booted` and an arm64 emulator serial from `adb devices`. Each command installs the corresponding local package and runs the selected scenes. Supply the IDs through `SIM` and `ANDROID_SERIAL`.

```sh
node examples/mobile/js.mjs ios "$SIM"
node examples/mobile/js.mjs android "$ANDROID_SERIAL"
```

Append scene names to run a subset. To stay in the live viewer, use `TIDE_JS_LIVE=1 node examples/mobile/js.mjs ios "$SIM" gltf`. Tap the left or right 10% of the viewport to change scenes. Drag inside the remaining area to send mouse movement to the scene. The host forwards resize events and resets its frame clock after interruptions.

The runner checks that the packaged script matches both the local bundle and the manifest digest. Only named scenes in the app package can run. The replay request in app storage selects a name. No JavaScript is accepted through that file.

## Live frame scheduling

iOS and Android share the same frame decision. After a successful present, the host checks the QuickJS animation queue **after** running microtasks. An active `Game`, a renderer with `setAnimationLoop`, or a pending texture poll can request another frame. A static scene with an empty queue waits for input, resize, visibility or focus changes, or resume. Its next draw starts with a reset clock. Stopping animation does not suppress system redraws. A ticketed one-shot probe also waits after writing its receipt. Multi-pass comparisons keep running until the last pass.

Wrappers that replace the built-in frame step continue to receive callbacks because they can own additional work, such as the optional document timers. The host reads the physical window size once per active redraw and uses that size for the session and surface. Surface acquisition still provides backpressure. The mobile host adds no per-frame GPU wait.

Check frame scheduling, mobile input and the checkpoint format without starting a window.

```sh
cargo test --locked -p tide3d-js --lib native_host_
cargo test --locked -p tide3d-mobile --lib
node --test tools/three/native/game-device.test.mjs
node tools/three/native/document-test.mjs
```

To build the same game for arm64 devices without installing or launching it, run the following commands. The iOS bundle requires development signing. The APK uses a local development key.

```sh
TIDE_GAME_SAMPLE=1 cargo tide build --platform ios --device examples/last-oil/main.ts
TIDE_GAME_SAMPLE=1 cargo tide build --platform android --device examples/last-oil/main.ts
```

With sampling enabled, [the device collector](../../tools/three/native/game-device.mjs) accepts two additional cumulative counters in `game-session.json`. Each successful present either requests a follow-up frame (`animationRequests`) or leaves the host waiting for events (`idlePresents`). Their sum equals `presentCalls`. The first idle decision triggers a checkpoint even if the scene never reaches 151 frames. These counts measure scheduling decisions only. Display timing, input latency, battery use and resume behavior require device tests.

## Measurements

Look in `target/three-native/results/ios` or `target/three-native/results/android`. Each run saves fixed 640 × 400 RGBA8 captures at zero-based frames 5 and 35, a live screen PNG, the application log, and a JSON report. Compare the fixed frames across hosts. The live view uses the actual display aspect ratio and a wall clock.

The native harness advances by 1/30 second per frame, skips six warmup frames, and samples the next 30. Every sample spans CPU frame encoding, JS callbacks, scene sync and queue submission. An explicit GPU wait follows each sample. The wait, image readback and file I/O are excluded. Median and nearest-rank p95 are in milliseconds. Simulator numbers are specific to the local host and do not predict phone FPS.
