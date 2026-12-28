# Hillclimb client verification

For a playable single-player run, use [the live Web and macOS entry](../../../docs/hillclimb-play.zh-CN.md). The original browser page and short native diagnostic below remain independent compatibility checks.

For Alpha-2, test a local checkout of [Hillclimb at d96aff3](https://github.com/flawnull/hillclimb/tree/d96aff341aef9ce7e31f3fe7f741f42d114af35a). Use a clean working tree at this exact revision. The harness reads the committed `app/page.tsx`, `app/globals.css` and pinned Tailwind config directly from Git. A sparse checkout needs the full `src` directory on disk, including the procedural engine audio module. No game bundle or external game assets are checked into this repository.

Run from the Tide3D root with the [browser prerequisites](../../../docs/compare.md), the matching three.js checkout and Node 22.15+.

```sh
npm ci --prefix tools/campus
mkdir -p target/hill-deps
npm install --prefix target/hill-deps --no-audit --no-fund --ignore-scripts \
  react@18.3.1 react-dom@18.3.1 three@0.173.0 zustand@5.0.3 \
  lucide-react@0.475.0 tailwindcss@3.4.17 postcss@8.5.2 clsx@2.1.1 tailwind-merge@3.0.1
node tools/three/build.mjs
node --test tools/three/reference/hill.test.mjs
TIDE_CAPTURE=1 node tools/three/reference/hill.mjs ../hillclimb three tide
```

The local client includes the original React page, HUD, controls, engine, terrain generation, track and car. The test host supplies a root element, maps `next/dynamic` to React lazy loading, compiles Tailwind and substitutes the renderer import. Production SSR and remote APIs are outside this test. All network requests are blocked. A request for the online leaderboard run token will therefore fail, as expected in the offline client. No scores are submitted.

The driver checks the browser backend, waits for initial renders, presses the accelerator to start a run, verifies speed above 3 m/s, records 60 consecutive completed render-call intervals while driving and verifies reset. The reported frequency is the rate of JavaScript draw submissions. This can be display limited and includes CPU work outside render(). The two renderers can traverse slightly different distances in the same number of submissions. Check both drawing buffer sizes and both screenshots before comparing. Driving does not verify completing the course.

## Frozen rendering

`TIDE_CAPTURE=1` writes a local, private `view.tide` in `target/reference/hill` from the start camera. Do not commit or redistribute it. Only the 3D view is included. Neither the React UI nor the race logic runs in this path.

```sh
TIDE_PACKET=target/reference/hill/view.tide
cargo run --release --locked -p tide3d-mobile --example packet --features packet -- "$TIDE_PACKET" target/reference/hill/macos
node tools/three/packet-web.mjs "$TIDE_PACKET" target/reference/hill/web
```

## Compatibility boundaries

- ACES filmic runs before fog with a per-material opt-out. A two-float trailer (`-2, exposure`) follows the last complete six-float point light in the view data only when ACES is active. A material switch of +256 skips tone mapping. Existing views without this trailer keep the original interpretation.
- `compile` enumerates visible materials and warms geometry, textures and instance data after connection. `compileAsync` waits for connection and for queued work when supported. Pipeline variants still compile on first use. `forceContextLoss` releases the renderer permanently.
- PCF and PCFSoft share the current 3×3 shadow filter. Physical materials without transmission, sheen or iridescence use the standard PBR path. Clearcoat and material-specific reflection maps are omitted. Counts are reported in `info.tide.physicalApproximations` and `info.tide.environmentApproximations`. Car reflections and distant hillside shading visibly differ.
- Uniform points and line segments use CPU-expanded camera-facing quads. Transparent sorting, per-vertex color and wide-line joins still need dedicated coverage.


## Native QuickJS gameplay

Use the native [JavaScript host build prerequisites](../native/README.md), a release `tide-js` executable, the SDK build and the same clean checkout as above. This route imports the upstream `Engine`, `TrackSpline`, `GameRenderer`, car registry and track registry directly. The host supplies Canvas2D, keyboard events, timing and rendering. It bypasses the React page, online services and browser audio. Vehicle physics remains upstream TypeScript running in QuickJS.

```sh
npm ci --prefix tools/three/native
cargo build --release --locked -p tide3d-js --bin tide-js
node tools/three/reference/hill-native.mjs ../hillclimb
node tools/three/reference/hill-native.mjs --verify target/reference/hill/quickjs/hill.json
```

The native benchmark substitutes one spatial index constructor in memory at bundle time. The default `TIDE_HILL_INDEX=1` uses the SDK's Rust point index when available. `TIDE_HILL_INDEX=0` keeps the upstream index. `TIDE_HILL_INDEX=verify` runs both to check every query, including result order. Use separate output directories and keep verification out of timing comparisons. The web run uses the upstream index. See [terrain queries](../../../docs/native-point-index.zh-CN.md) for coverage and [the desktop comparison](../../../docs/native-extraction.zh-CN.md) for results.

The desktop runner uses a POSIX named pipe. On a trusted local checkout it can take minutes to generate the entire course on QuickJS. `probe.stageMs` measures synchronous track generation separately from overall `setupMs`. Both use elapsed time and can include system scheduling delays. The separate diagnostic `--road-only` calls the pinned revision's internal `prepareTrack` without adding terrain or vegetation. Its output is under `quickjs-road`.

The client advances the original countdown at 60 Hz, then schedules the application's render loop with 36 host callbacks spaced 1/30 s apart on the simulation clock. It presses the accelerator, steers right, releases steering, then brakes. The six samples test speed, steering, position and braking. Frames 5 and 35 should show the chase camera moving and the tail lamps turning on. This short offscreen run omits player-facing UI and does not measure live presentation speed. Randomized procedural textures may vary.

For a local mobile comparison, use a fresh private staging directory. Keep this output and the temporary development builds out of version control and distribution.

```sh
export TIDE_JS_OUT="$(mktemp -d)"
export TIDE_SCENE=probe
node tools/three/reference/hill-native.mjs ../hillclimb
node tools/three/native/mac.mjs entry
sh examples/mobile/build-ios.sh
node examples/mobile/js.mjs ios "$SIM" entry
TIDE_ANDROID_EMULATOR=1 sh examples/mobile/build-android.sh
node examples/mobile/js.mjs android "$ANDROID_SERIAL" entry
node tools/three/reference/hill-native.mjs --verify \
  "$TIDE_JS_OUT/results/macos/entry.json" \
  "$TIDE_JS_OUT/results/ios/entry.json" \
  "$TIDE_JS_OUT/results/android/entry.json"
```

The verifier requires matching bundle digests, identical vehicle and track settings, and sample differences below 0.00001 for each position, velocity and control value. Use a different directory for the road-only diagnostic.
