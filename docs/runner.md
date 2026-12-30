# Running Tide3D across hosts

Use a current stable Rust toolchain. The [workspace alias](../.cargo/config.toml) builds the [local runner](../tools/xtask/src/main.rs) with the checked-in lockfile. Run commands from the repository root. The Rust runner uses the standard library. The JS game starter installs its local scene tools on first use.

```sh
cargo tide help
cargo tide doctor
```

`doctor` checks Rust, Cargo, wasm-bindgen, NSH, Node, installed Rust targets, the iOS simulator SDK and Android tool paths. It reports missing optional tools. It does not probe live GPUs or launch devices.

## JavaScript and TypeScript games

Use the [host prerequisites](../tools/three/native/README.md#开始). The SDK creates one bundle before the platform is selected. Mobile play commands target a booted simulator or emulator and share one development app ID. Add `--device` to a mobile build to create an Android debug APK or an unsigned iOS device bundle without installing it. See the [game guide](gameplay-foundations.zh-CN.md) for host selection, storage and limits.

```sh
cargo tide new ../my-game --lang ts         # or --lang js
cargo tide play examples/night-watch/main.ts --platform desktop
cargo tide play examples/night-watch/main.ts --platform web
cargo tide play examples/night-watch/main.ts --platform ios
cargo tide play examples/night-watch/main.ts --platform android
cargo tide build --platform web examples/night-watch/main.ts
```

## Agent CLI · Alpha-1

The [architecture RFC](architecture-rfc-v1.zh-CN.md) defines the fixed step and the distinction between a logic check, a rendered frame and an interactive run. These commands run a trusted local TypeScript entry that calls `Game.start()`. They use the same bundle on macOS QuickJS and Web. Rust-only projects can keep using the commands above without installing this toolchain.

Use Node 22.15+, npm and curl. Run `cargo tide starter` for an offscreen PNG of the project template or `npm ci --prefix tools/three/native` for setup alone. The packager [verifies and caches pinned r188 inputs](../tools/three/native/README.md#固定版本和离线构建) or reads the commit from `THREE_DIR` or `../three.js`. Web also needs the [Wasm tools](#web-development), [Playwright and a WebGPU browser](compare.md). Arguments are relative to the repository root.

```sh
mkdir -p target
cargo tide play                          # local WebGPU, arrow keys and space. Stop with Ctrl+C.
cargo tide verify alpha-1                # runs both hosts, writes summary.json and evidence
cargo tide simulate --entry examples/alpha-1/main.ts --input examples/alpha-1/replay.json \
  --host macos --seed 42 --ticks 180 --headless --json > target/logic.json
id=$(node -p 'require("./target/logic.json").runId')
cargo tide inspect scene --run "$id" --tick 60 --json
cargo tide inspect materials --run "$id" --tick 0 --json
cargo tide screenshot --run "$id" --tick 180 --camera player --json
cargo tide simulate --run "$id" --host web --json
cargo tide profile --run "$id" --host macos --frames 60 --json
cargo tide profile --run "$id" --host web --frames 60 --json
```

Use `cargo tide simulate --help` for all options. The sample defaults to 180 ticks with seed 42 and **no input**. Pass `--input` to move. Seeds are unsigned 32-bit integers. The runner accepts 0 to 1,000,000 ticks and 1 to 100,000 profile frames.

A v1 input file contains ordered button edges. Tick 0 is the initial snapshot. Edges at the same tick keep their file order. Later edges remain in the archive and contribute to `ignoredInputEvents` when the run stops early.

```json
{"version":1,"events":[{"tick":1,"action":"right","pressed":true},{"tick":60,"action":"right","pressed":false}]}
```

| Command | Evidence |
| --- | --- |
| `simulate` | Runs at 60 ticks/s. `--headless` uses the macOS logic host without a device or window. A rendered simulation draws one final frame and reports its PNG path. Replaying a headless run preserves that mode unless you specify a host. Use `--host macos` to render a headless run. |
| `inspect scene`, `inspect materials` | Returns the selected data, HUD, events and diagnostics through `--tick` (default last). `source` identifies an archived endpoint or a replay from tick 0. Intermediate macOS queries use the logic host. Intermediate Web queries need WebGPU. |
| `screenshot` | Replays the requested prefix and writes a fresh PNG under `target/agent/screenshots/`. The single active game camera is named `player`. The capture includes 3D and the game HUD. |
| `profile` | Accepts the same entry and input options as a new simulation or replays an ID. Draws the final `--frames` steps (default 60), repeating the final view if ticks run out. Check `profile.steppedFrames` for the number that advanced logic. |

### Reading evidence and recovering from errors

`--json` writes one line with `version: 1` to stdout. Build logs go to stderr. Simulations and profiles report `runId`, `buildId`, `engineId`, host, seed, tick rate, final snapshot, events, diagnostics and profile. `profile.cpuMs` covers each measured step, if any, and drawing through submission. First-frame setup inside draw is included. `logicMs` totals all steps including fast-forward. `matrixMs` covers the renderer’s explicit scene and camera matrix updates. `queueMs` includes the wait for completion. Inspect median, P95 and samples separately. Missing metrics such as hardware GPU timestamps or memory usage stay `null`. Offscreen timings cannot establish interactive FPS.

- Exit **0** means the requested operation succeeded. A successful inspect or screenshot can still contain game errors.
- Exit **2** means a simulation or profile completed with error diagnostics. Keep the run ID. Inspect the reported tick, object and material, correct the source, then repeat the original entry and input command for a new build.
- Exit **1** means the requested evidence could not be produced. Read `error.code` and `diagnostics[0].suggestion`. For strict rendering failures, try `simulate --headless` first. To preview invalid material values, explicitly add `--diagnostic` to each rendered command. That preview keeps the diagnostic and does not change the authoring values.

Each simulation or profile publishes a fresh `target/agent/runs/<runId>/` containing `run.json`, `bundle.js` and optional `final.png`. A run ID pins the metadata and input by SHA-256. The metadata pins the bundle and image. `--run` takes only a trusted local ID. These checks detect changed files and cannot verify the origin of code supplied by others.

Replays require a matching engine revision. The original entry and input files can change without altering a replay. A new simulation or profile using `--run` records `parentRunId`. A simulation replay preserves the original host and logic mode by default. Pass `--host macos` or `--host web` to request a rendered run. Replay covers the bundle, fixed step, seed and recorded actions. External assets, asynchronous inputs, browser versions and arbitrary JS heap state are outside this guarantee. Keep local artifacts private. `cargo clean` can remove them.

Run `node --test tools/agent/cli.test.mjs` for offline tests of the command and archive contracts.

### Continuous gameplay replay

Use the Agent prerequisites above on macOS. [Beacon Isles](../tools/three/reference/beacon-replay.mjs) checks a 540-tick harbor patrol from one TypeScript bundle. It runs a QuickJS logic control, headless Chrome WebGPU and offscreen QuickJS + Metal. Neither rendered host opens a window. The normal `simulate` and `profile` commands keep their existing behavior.

```sh
node --test tools/agent/cli.test.mjs tools/agent/replay.test.mjs
node tools/three/reference/beacon-replay.mjs target/beacon-replay
node tools/three/reference/beacon-replay.mjs target/beacon-main main
node tools/three/reference/beacon-replay.mjs target/beacon-hunt rpg
node tools/three/reference/beacon-replay.mjs target/beacon-rescue rescue
TIDE_PREWARM=1 node tools/three/reference/harbor-replay.mjs target/harbor
node tools/three/reference/harbor-closure.mjs target/harbor
node tools/three/reference/harbor-streaming.mjs target/harbor
node tools/three/reference/harbor-detail.mjs target/harbor
node tools/three/reference/residency-cycle.mjs target/residency.json
node tools/three/reference/partition-scale.mjs target/partition-check
node tools/three/reference/harbor-pipelines.mjs target/harbor
node tools/three/reference/harbor-pointer.mjs target/harbor
node tools/three/reference/network-restore.mjs target/network-restore --multi
```

The [replay helper](../tools/agent/replay.mjs) accepts another entry, input, tick count, capture tick and verification function. Games using `levels` can request additional `levelTicks` inspections. Each rendered step checks the tick and renderer frame number and records draw calls and triangles. Both hosts complete every submission before starting the next frame. Web uses browser animation callbacks. Metal uses 60 Hz deadlines on a monotonic clock and resets the deadline after more than half a period of lateness. Both run one simulation step per frame, even when late.

- `summary.json` includes the Git revision, logic run ID, bundle and input hashes, device, measurements, milestones and image differences. The patrol checks 19 snapshots, including both sides of each assist, return to port and the one-time badge and 12-coin award. Hit evidence comes from HP changes in level inspections. Integer values and transitions must match exactly. For non-integer observations such as fractional clock hours, the allowed relative difference is `Number.EPSILON`. The summary records the count, largest absolute deviation and its path.
- `web.json` and `macos.json` contain ordered samples and level inspections. `stepMs` covers input and simulation. `cpuMs` runs from frame start through submission, including inspections. `queueMs` runs from the same start through queue completion. In the summary these map to `logicMs`, `cpuMs` and `fullMs`. `waitMs` is the difference between full and CPU time. On Metal, `callbackMs` includes the QuickJS callback and synchronous bridge work, and `submitMs` measures the queue submission call. Both are part of CPU time. GPU hardware and display timing stay null.
- The patrol includes the first frame in all 540 samples. `overBudget` counts full frames above 1000/60 ms. `longIntervals` counts adjacent frame starts more than 25 ms apart across 539 intervals. Each interval is associated with the preceding tick. The time after completion includes pacing and host scheduling. `completedFps` spans the first start through the last completion. It measures offscreen delivery only.
- The four 640 × 400 PNGs include 3D and HUD. Readback follows the last completion. Tick 230 comes from a separate, continuously rendered prefix so the measured run never pauses for a screenshot. RGB differences compare the two times within each host and both hosts at matching ticks.

The [harbor control](../tools/three/reference/harbor-replay.mjs) also removes the bridge inputs and checks arrival in both simulations. `replayLagMs` reports elapsed time in excess of the requested tick count at 60 Hz. It does not count lost simulation steps.

Use the same archive directory for the harbor scripts. The closure run tests a blocked delivery with a final draw, then renders every step with one road reopened. The streaming run changes perspective 80 times in 160 steps and checks repeated views against real renderer allocations. Paced runs sample `profile.residency` only at explicit level checkpoints on supported renderers. These counts cover source buffers and image handles. Driver allocation pools, frame targets and device memory usage require separate measurements.

Set `TIDE_PREWARM=1` to run `renderer.compileAsync(scene, camera, { includeInvisible: true })` before the first simulation step of a paced replay. The duration is reported separately from the loop. The [pipeline comparison](../tools/three/reference/harbor-pipelines.mjs) needs that completed replay and its local archive. It runs the same bundle with fresh renderers on both hosts, checks all draw and triangle counts, gameplay checkpoints and the final PNG hash, and reports creation ticks. OS and driver caches may persist.

The optional fourth argument `scene` to the material comparison selects the R50 scene bridge as baseline. It uses the same Rust host for both versions. The profiler reports batch membership hits and probes on both platforms. On QuickJS, `worldBytes` measures bridge packets for ordinary draws and `worldPatchRows` counts matrix edits requested, including any attempts followed by fallback. Neither measures GPU bytes.

```sh
node tools/three/reference/material-pairs.mjs target/scene-pairs guard macos scene
node tools/three/reference/material-pairs.mjs target/scene-pairs main macos scene
```

Set `TIDE_RENDER_PHASES=1` for a separate diagnostic run. In `breakdown`, `materialMs` covers the Game preflight, `overlayMs` covers attaching and removing the HUD and UI, and `renderMs` includes the complete render call. For a single scene pass, `collectMs`, `viewMs` and `classifyMs` split `batchMs`. The inner counters describe the last scene draw if there are multiple passes. `backendMs` measures the renderer's backend call and can overlap native CPU work. Keep it separate from the Metal queue submission timer. On native hosts `otherCallbackMs` is the residual per frame including any inspections.

The [material comparison](../tools/three/reference/material-pairs.mjs) needs the R49 commit available locally. It substitutes three JS modules via esbuild without switching branches. It uses the same host for A, B, B, A and a final diagnostic B. Pass `guard`, `main` or `warehouse` and the host name.

```sh
node tools/three/reference/material-pairs.mjs target/material-pairs guard macos
```

## Workspace commands

| Command | Result |
| --- | --- |
| `cargo tide new ../my-game` | Generate an independent Cargo package with a local engine dependency and the `app` feature. |
| `cargo tide new ../my-trail --example game` | Generate a controllable cube with a fixed-step [character controller](gameplay.md). |
| `cargo tide new ../my-reef --example fish` | Generate a project that loads and rotates a fish model from `assets/reef.glb`. |
| `cargo tide web ../my-game` | Build its `src/main.rs` for Wasm and serve the generated page on port 8044. |
| `cargo tide run desktop atoll` | Play [Pearl Passage](atoll.md) with 10,000 moving fish and paged terrain. |
| `cargo tide run web atoll` | Play the same game in WebGPU, with optional Web Audio effects. |
| `cargo tide run desktop expedition` | Play [Sun Cell Trail](expedition.md) in a native window. |
| `cargo tide run web expedition` | Build the same game for WebGPU and serve it locally with a touch and keyboard HUD. |
| `cargo tide run desktop frontier` | Follow the pilot over streamed terrain with a fixed simulation step. |
| `cargo tide run desktop school` | Load an animated group through the App API. |
| `cargo tide run desktop hello` | Animate a cube with the built-in host. |
| `cargo tide run desktop orbit` | Fly around a procedural planet. |
| `cargo tide run desktop lagoon` | Open the Lagoon scene with a GLB model and instanced geometry. |
| `cargo tide run web lagoon --port 0` | Build and preview Lagoon with interactive lighting and material controls. |
| `cargo tide run web orbit --port 8043` | Inspect the draw counts and copy example sources. |
| `cargo tide run desktop` | Open Buoy run in a native window. |
| `cargo tide run desktop island` | Sail without pickups. |
| `cargo tide run desktop reef` | Play an embedded animated GLB. |
| `cargo tide run desktop reef --watch path/to/model.glb` | Replace the GLB as a local file changes. Use a path relative to the repo root or an absolute path. |
| `cargo tide build desktop` | Compile the release island binary to `target/release/examples/`. |
| `cargo tide run web` | Build the WebGPU bundle, start a loopback server and print the mission URL. |
| `cargo tide run web reef --port 0` | Open a free loopback port and print the Reef URL with live GLB updates. |
| `cargo tide build web` | Create a self-contained `target/web/` directory. |
| `cargo tide serve island` | Start the local server using an existing bundle. |
| `cargo tide build ios` | Build `target/mobile/TideIsland.app` for an arm64 iOS simulator. |
| `cargo tide build ios compare` | Package the three [comparison scenes](compare.md#four-platform-replay) for the arm64 iOS simulator in `target/mobile/TideCompare.app`. |
| `cargo tide build android compare` | Package the three prepared comparison scenes. See the [emulator setup](mobile.md#android-emulator-with-host-vulkan) for the opt-in GFXStream build. |
| `cargo tide build android` | Create `target/mobile/TideIsland-debug.apk` for an arm64 Vulkan device. |
| `cargo tide run nsh` | Run the [Native Shell example](nsh.md) with the installed NSH CLI. |
| `cargo tide compare [--port N]` | Prepare the [comparison](compare.md) from a local three.js checkout and serve on loopback, default port 8047. |
| `cargo tide bench examples` | Build the comparison and run the isolated Chrome benchmark with Playwright. Open `target/compare-results/advanced.html` for offline inspection. |
| `cargo tide bench horizon` | Run the regions, terrain, dynamic actors, playground and Atoll checks. |
| `cargo tide bench regions`, `terrain`, `actors` or `playground` | Run a single part of the Horizon suite. |
| `cargo tide bench engine` | Check ECS motion, gameplay, GPU pages, textured visibility and the shadowed Expedition replay. |
| `cargo tide bench ecs`, `gameplay` or `paging` | Run one of the three subsystem checks. |
| `cargo tide bench pipeline` | Verify [Sponza color and meshlet selection](pipeline.md) after `python3 tools/architecture.py`. |
| `cargo tide bench runtime` | Run the [integrated runtime checks](runtime.md) on the bundled assets. |
| `cargo tide bench streaming` | Exercise native decoding, admission and eviction. |
| `cargo tide bench crowd` | Sample and draw 10,000 Reef actors. |
| `cargo tide bench meshlets` | Check clustered Sponza depth after `python3 tools/architecture.py`. |
| `cargo tide bench architecture` | Run the [Intel Sponza](architecture.md) benchmark after `python3 tools/architecture.py`. |
| `cargo tide check` | Check formatting, test all workspace targets and core, asset and world doctests, then run Clippy with warnings denied. |
| `cargo tide smoke` | Open the native smoke and replay windows, check asset replacement, and run GPU visibility, skinning, scene, lighting and model checks. |
| `cargo tide bench million` | Run the [million-instance scan comparison](million.md) and the scene update benchmark in release mode. |

The optional scene argument is `mission`, `island`, `reef`, `orbit`, `lagoon`, `atoll` or `expedition` for desktop and WebGPU. Desktop also accepts `hello`, `school`, `frontier` and the [comparison examples](compare.md). Both mobile commands support `mission` or `island`. All four hosts default to `mission` through the CLI. The lower-level island example and mobile shell scripts retain free sailing by default. Mobile builds require the [platform toolchains](mobile.md) and a POSIX shell. The runner only builds packages. Device selection and installation remain separate.

## Standalone projects

Run `cargo tide new ../my-game` from the checkout, then `cargo run --release` in the new project. Project paths for `new` and `web` are relative to the invoking directory. Use a new directory name starting with an ASCII letter. Existing directories are never overwritten. The manifest points at this checkout and the binary is named `tide_app`.

The default starter uses the [rotating cube](../examples/hello.rs). For a model-loading starter, use the [fish example](../examples/fish.rs). Run these commands from the checkout after installing the Web tools below. Close the desktop window before starting the preview.

```sh
cargo tide new ../my-reef --example fish
(cd ../my-reef && cargo run --release)
cargo tide web ../my-reef --port 0
```

The generator copies the example into `src/main.rs`, changes the model path to `assets/reef.glb` and copies the model there. Run the desktop binary from the generated package directory so relative paths resolve correctly. The same entry point works on WebGPU. The mobile packages still use the island hosts.

For either template, keep the first canvas in `index.html` and size it with CSS. The Web command writes `index.html`, `tide3d.js` and `tide3d_bg.wasm` to the project's `target/web/`. Place any additional GLBs directly under the project's `assets/` directory. The builder copies eligible files into `target/web/assets/` and removes stale GLBs there on rebuild. Treat this directory as generated output.

- Use a lowercase `.glb` extension. Names may contain ASCII letters, digits, underscores, hyphens and single dots between nonempty components, as in `fish-2.v1.glb`.
- The packager skips nested directories, symbolic links to files and other file types. It rejects links in place of the source or output asset directory. Each bundled file can be up to 128 MiB.
- The preview serves a snapshot of the generated page, bindings and packaged models from memory. For example, the fish is available at `/assets/reef.glb`. Requests cannot name arbitrary files in the project. Restart the command to rebuild after edits. For static hosting, publish the contents of the project's `target/web/`.

## GPU checks

`cargo tide smoke` runs both `driven_check` and `light_check` in the normal and forced `--direct-only` modes. It also runs `model_check` with the `models` feature to test GLB placements and procedural geometry in one depth pass. The smoke suite needs a desktop session for its windowed examples.

`cargo tide bench million` runs two offscreen release binaries in sequence and prints their JSON reports. `million` compares scan modes and checks GPU counts against a CPU reference at five visibility levels. `million_scene` measures sparse scene updates and visibility reuse. Use a host with GPU culling and indirect draws for this command.

## Web development

Install the matching CLI once. You can also set `WASM_BINDGEN` to an executable path or place it under `target/tools/`.

```sh
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.130 --locked
cargo tide run web
```

Follow the printed URL in a browser with WebGPU support. The default port is 8042. Set `--port 0` for a free port or choose another port with `--port 8080`. Stop the server with Ctrl+C. While it is running, `cargo tide build web` in another terminal updates the files for the next browser refresh.

| Local route | Scene |
| --- | --- |
| [/?mission](http://127.0.0.1:8042/?mission) | Collect three buoys and dock. |
| [/?mission&cull](http://127.0.0.1:8042/?mission&cull) | Request indirect rendering. Inspect `document.querySelector('canvas').dataset.culling` for the effective mode. |
| [/](http://127.0.0.1:8042/) | Sail freely. |
| [/orbit.html](http://127.0.0.1:8042/orbit.html) | Compare indirect and direct instancing. |
| [/lagoon.html](http://127.0.0.1:8042/lagoon.html) | Orbit the model and adjust roughness, metallic finish and sunlight. |
| [/reef.html](http://127.0.0.1:8042/reef.html) | Adjust the model pose, animation speed and camera. |
| [/reef.html?watch](http://127.0.0.1:8042/reef.html?watch) | Watch the development GLB and keep the last accepted revision on error. |

The workspace server binds to 127.0.0.1 and serves only the known bundle paths using GET and HEAD. `cargo tide serve lagoon` reuses the built bundle, including `lagoon.html`, `lagoon.js` and `lagoon.css`. It reads `reef.glb` from `examples/data/` and checks file length and modification time before reusing its cached bytes. Replacing the file while preserving both fields can require a server restart. The WebGPU client uses conditional requests with an ETag. Other files come from `target/web/`. A separate static deployment uses the copy of the model inside that directory. Use HTTPS outside localhost. The browser tests are described in [web parity](../tools/web-parity.md).

The runner selects Cargo via `TIDE_CARGO`, then `rustup which cargo`, then the Cargo executable in its environment. Native desktop and browser builds explicitly use the repository's `target/` directory. `cargo tide check` honors the selected Cargo's existing cache settings.
