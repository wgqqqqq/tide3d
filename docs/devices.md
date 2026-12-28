# Mobile benchmark collection

Use [devices.mjs](../tools/compare/devices.mjs) to read a Tide3D comparison app on one specified device. It uses Node 22, Android platform-tools or Xcode, with no npm dependencies. The collector never installs, launches or stops the app. The optional deployment and replay commands below are separate.

```sh
export PATH="${ANDROID_HOME:-$HOME/Library/Android/sdk}/platform-tools:$PATH"
export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
node tools/compare/devices.mjs list
node tools/compare/devices.mjs sample android emulator-5554
node tools/compare/devices.mjs collect android emulator-5554 sponza --frames
```

Use an exact ID from `list` and substitute `ios` plus a UDID for Apple targets. The list includes booted simulators and can include unavailable paired phones. A missing host tool appears under `errors`. Device IDs appear in the local inventory and are omitted from exported metadata.

Use `--physical` on every phone collection. Android classification uses the ADB serial, hardware and model markers, and QEMU properties. Verify the hardware inventory when using third-party virtual devices. Apple hardware must have CoreDevice's physical flag. A paired phone still needs connectivity, Developer Mode and a trusted, unlocked connection. The simulator uses a separate CoreSimulator entry.

## Prepare a comparison build

Follow the [mobile prerequisites](mobile.md). Prepare the comparison GLBs and [Intel Sponza geometry](architecture.md) locally. Keep the benchmark assets and their credits together.

```sh
cargo tide bench examples
python3 tools/architecture.py
```

Use `scene=sponza`, `scene=actor_parade` or `scene=world_stream` for the complex suite. The three original examples also work with `instancing_scatter`, `performance_renderbundle` and `lights_dynamic`. Each app launch consumes one `replay.txt` request.

### Android phone

The development APK contains a release Rust library and enables `run-as` for local diagnostics. Build with the emulator workarounds disabled. Set `serial` to the intended test phone, then install this APK on that device.

```sh
TIDE_ANDROID_EMULATOR=0 TIDE_COMPLEX=1 TIDE_SCENE=compare sh examples/mobile/build-android.sh
adb -s "$serial" install -r target/mobile/TideCompare-debug.apk
```

In one terminal, start the collector with the expected rotation. Wait for `Ready`. It checks for a new or changed report for up to 180 seconds and records a host sample on each side of the run.

```sh
node tools/compare/devices.mjs collect android "$serial" sponza --physical --wait --rotation 0 --frames
```

In a second terminal with the same serial, request the replay and cold-start just the comparison app.

```sh
pkg=dev.tide3d.compare
adb -s "$serial" shell am force-stop "$pkg"
adb -s "$serial" shell "run-as $pkg sh -c 'mkdir -p files && echo sponza:0 > files/replay.txt'"
adb -s "$serial" shell am start -n "$pkg/android.app.NativeActivity"
```

### iPhone or iPad

The device build uses the iPhoneOS SDK and produces an unsigned bundle. Apply the test team's development signature with an embedded profile covering `dev.tide3d.compare` and the selected device. Use the resulting development-signed bundle for installation. The ad-hoc signed simulator build cannot be installed on a phone.

```sh
rustup target add aarch64-apple-ios
TIDE_IOS_DEVICE=1 TIDE_COMPLEX=1 TIDE_SCENE=compare sh examples/mobile/build-ios.sh
app=target/mobile/device/TideCompare.app
# Sign the device bundle before running the following commands.
codesign --verify --strict "$app"
xcrun devicectl device install app --device "$UDID" "$app"
```

Set `UDID` to the test phone from `list`. With that device unlocked, copy the request into the development container and launch the comparison app.

```sh
pkg=dev.tide3d.compare
printf '%s\n' sponza:0 > target/mobile/device/replay.txt
xcrun devicectl device copy to --device "$UDID" --domain-type appDataContainer \
  --domain-identifier "$pkg" --source target/mobile/device/replay.txt --destination Documents/replay.txt
xcrun devicectl device process launch --device "$UDID" --terminate-existing "$pkg"
```

After the app logs `Tide3D replay complete sponza`, export the result. For repeat runs, start this command with `--wait` before triggering the next replay. On physical iOS this option requires an existing readable result for the initial comparison.

```sh
node tools/compare/devices.mjs collect ios "$UDID" sponza --physical --rotation 0 --frames
```

## Interpret and repeat

Each export gets a new directory under `target/devices/<platform>-<kind>/`. The app's raw JSON stays intact. The companion `device.json` records the hardware class, model, OS, collection time, per-pass CPU and batch p50/p95 in milliseconds, and available telemetry. Without `--wait`, the command reads the latest file and sets `observedUpdate` to false. An external sample taken at export can be much later than the measured run. Avoid starting another replay during export.

| Source | Counters | Interpretation |
| --- | --- | --- |
| Android pass | Process RSS and lifetime peak RSS in KiB from `/proc/self/status` | Recorded after the timed queue waits |
| Android external sample | PID, RSS, lifetime peak, battery percent and °C, OS thermal status code | The battery sensor measures the battery. Emulator readings can be synthetic |
| iOS pass | Process RSS, lifetime peak and physical footprint in KiB, system thermal state | Mach task counters and `NSProcessInfo` sampled in the app |
| iOS simulator external sample | PID and host process RSS in KiB | Host memory only. Physical iOS uses in-app samples exclusively |

Older reports and unavailable fields can yield `null`. Process memory includes more than GPU allocations. The high-water mark includes startup and previous passes. Android kernel RSS counters are approximate. Use the maximum observed peak across passes. A batch measures elapsed submission and completion time per frame. It can differ from presented frame time and GPU execution time.

Complex replays use two Auto passes with 32 CPU samples and eight timed batches each. The original examples use six passes with 96 CPU samples and eight batches each. For `--frames` the collector validates 768 × 512 RGBA8 readbacks at ticks 221, 90 and 420 for each requested mode. Capture transfers happen after the replay.

For a repeatable comparison, hold the build, device, charging state and scene fixed. Run one host at a time. Record a cool baseline, repeat consecutive runs and compare thermal state and p95 before pooling results. Rotations 0, 1 and 2 vary mode order for the original examples. The complex suite always measures Auto. Keep emulator, simulator and physical results separate. Run the parser and replay tests with `node --test tools/compare/devices.test.mjs`.
