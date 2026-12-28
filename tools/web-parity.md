# Desktop and browser replay check

This check needs a working desktop display, the [WebGPU build tools](../README.md#browser), Node.js 22 or later, and Playwright with Chromium. The test launches a separate browser process with a temporary profile. No logged-in browser session is needed.

In one terminal, serve the web build from the repository root.

```sh
sh tools/build-web.sh
python3 -m http.server 8040 --bind 127.0.0.1 --directory target/web
```

In another terminal, run the native replay, then exercise the browser host. The following setup keeps Playwright packages and results inside the ignored target directory.

```sh
mkdir -p target/parity
npm install --prefix target/parity --no-save playwright
target/parity/node_modules/.bin/playwright install chromium
cargo run --locked --example island -- --replay > target/parity/native.log
PLAYWRIGHT_PATH="$PWD/target/parity/node_modules/playwright/index.mjs" \
  node tools/web-parity.mjs http://127.0.0.1:8040/ target/parity/native.log target/parity/results
```

The final directory argument is optional. When supplied, it receives screenshots and `parity.json` with browser version, adapter information, canvas sizes, submitted frame counts and transforms. On failure the script attempts to save `failure.png`.

- Set `CHROME_PATH` to an installed Chrome or Chromium executable to use it instead of the Playwright browser download. Use `HEADFUL=1` if hardware acceleration requires a visible window.
- Set `PLAYWRIGHT_PATH` to an absolute path to an existing Playwright or playwright-core `index.mjs`. Omit it when `playwright` is already available to Node in this repository.
- `SWIFTSHADER=1` explicitly requests Chromium's software WebGPU path for testing. Check the reported adapter. Software results cannot establish hardware support or real-device performance.

The script adds `?verify=1` to enable transform logging. It samples the sea, red roofs and grass in a compositor screenshot, steers by keyboard and emulated touch, and checks camera movement through the projected pier position. It exercises orbit, wheel, pinch, resize, interrupted replay, docking, reset and help.

After a complete 156-step replay the test compares the boat transform with the desktop log. It permits a maximum absolute difference of 0.00001 per element. The trace stops before automatic docking, which would otherwise replace the integrated position with a constant. Screenshots check scene visibility. Pixel equivalence between Metal and WebGPU is outside this check.

A second pass runs without instrumentation in a 2× mobile viewport and checks rotation, touch navigation and replay. The last check simulates a missing WebGPU API and looks for the retry button. Physical phones require separate testing.

## Buoy run and live GLB replacement

Use `cargo tide run web` to start the development server. Set `PLAYWRIGHT_PATH` and `CHROME_PATH` as needed, then run these checks in another terminal.

```sh
cargo tide smoke > target/native.log
node tools/mission-smoke.mjs http://127.0.0.1:8042/ target/native.log target/mission-check
node tools/web-parity.mjs http://127.0.0.1:8042/ target/native.log target/free-check
node tools/reef-smoke.mjs http://127.0.0.1:8042/ target/reef-check
node tools/watch-smoke.mjs http://127.0.0.1:8042/
```

The mission run requests GPU culling. It checks marker visibility, interruption, reset, return to free sailing and the exact three pickup ticks before docking. The watch check serves valid, unchanged, damaged, restored and unavailable responses through Playwright interception. Source files stay intact.

## Orbit and standalone apps

Use a Chrome WebGPU adapter and the same Playwright setup. Start the examples with `cargo tide run web orbit --port 8043`. For the second check, start an unmodified starter using `cargo tide new ../my-game` followed by `cargo tide web ../my-game --port 8044`.

```sh
node tools/orbit-smoke.mjs http://127.0.0.1:8043/ target/orbit-check
node tools/starter-smoke.mjs http://127.0.0.1:8044/ target/starter-check
```

Orbit checks visible counts, geometry batches, upload bytes and draws through LOD, direct mode, population changes, camera motion, reset, resize and playback. It compares all three displayed Rust files to the checkout. The starter check tests animation and resize at 2× pixel density, removes CSS sizing through request interception to exercise an intrinsic canvas, then detaches the canvas.

## Lagoon and model loading

In separate terminals start `cargo tide run web lagoon --port 8045` and `cargo tide web ../my-reef --port 8046`. Create the second project first with `cargo tide new ../my-reef --example fish`.

```sh
node tools/lagoon-smoke.mjs http://127.0.0.1:8045/ target/lagoon-check http://127.0.0.1:8046/
```

This exercises a million particles, a hundred spheres and three textured model placements in the same view. It checks network requests, material and lighting deltas, visibility reuse, rendered pixels after reset, source code, orbit, animation and portrait layout. The optional third argument adds a Fish starter run with successful loading, an animated transform and a simulated missing GLB.
