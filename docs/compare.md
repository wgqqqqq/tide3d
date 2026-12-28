# three.js example comparisons

The [comparison page](../examples/compare/index.html) advances the upstream scene and the Rust port with the same clock, viewport and input. The benchmark runs each implementation separately. This lets us compare development effort, check the images and find expensive frames without charging one runtime for the other's work.

![Two thousand flowers sampled on a torus knot, rendered on the same tick](compare.png)

## Reproduce

Use Rust with the [Web tools](runner.md), Git and Node.js 22 or later. Place a three.js Git checkout next to Tide3D or set `THREE_DIR`. The runner uses `git show` at [9f75186](https://github.com/mrdoob/three.js/tree/9f75186752b0f456519e854f49f326e368bfa956), package version 0.188.0. An existing checkout can stay on any branch containing that Git object. If you have no checkout yet, a blob-filtered clone avoids checking out the example asset tree.

```sh
git clone --filter=blob:none --no-checkout https://github.com/mrdoob/three.js.git ../three.js
```

The following commands run from the Tide3D root. Chrome with WebGL 2 and WebGPU is needed for live comparison. The automated tests additionally need Playwright. The runner looks for a local or global installation and uses installed Chrome or Playwright Chromium. For explicit paths set `PLAYWRIGHT_PATH` to the absolute Playwright module file and `CHROME_PATH` to a browser executable. The recorded run used Playwright 1.58.2.

```sh
cargo tide bench examples
node tools/compare/smoke.mjs
# Optional, needs a local GPU and the browser captures above
cargo run --release --features app --example compare_native
node tools/compare/report.mjs --native
# Open http://127.0.0.1:8047/
cargo tide compare
```

Open `target/compare-results/advanced.html` for a self-contained comparison of the three larger scenes. It includes paired screenshots, a wipe, amplified absolute differences and source code. The optional native command replays all nine frames offscreen, compares native RGB to the Wasm captures and writes `native.json`. The report flag includes this additional comparison. A new browser run replaces the offline report.

The live viewer can also run before benchmarking. Refresh it after measuring. It displays the results for that build even on a different viewing device. The build key covers the Wasm and bindings, input harness, measurement script, three.js revision and instrumented scene modules. Changing those inputs invalidates the table on the next build. `target/compare/` is a local static distribution. `target/compare-results/` also includes timing samples, the hit sequence, PNG captures and fourfold-amplified differences. A failed run exits nonzero. Performance values are observations, never CI pass criteria.

For a native window, prepare the geometry and textures once using either Web command. Raycast only needs Rust.

```sh
cargo tide run desktop instancing_scatter
cargo tide run desktop performance_renderbundle
cargo tide run desktop lights_dynamic
cargo tide run desktop geometry_cube
cargo tide run desktop instancing_dynamic
cargo tide run desktop instancing_raycast
```

For the [Android emulator](mobile.md#android-emulator-with-host-vulkan), the [recorded captures](compare-android.json) use the same three Rust modules. All six flower and bundle images matched Tide3D WebGPU RGB exactly. The three lighting images differed by at most 0.000004 out of 255 in mean absolute RGB error, rounded to six decimals. The reference WebGPU run and Android emulator shared the same Apple M4 host.

## Four-platform replay

The [complex workload suite](complex.md) adds Intel Sponza, a moving school with 10,000 skinned actors and streamed terrain. It has a shorter Auto-only schedule with its own results directory. For physical phones, see [device collection](devices.md).

This sweep compares Tide3D to itself on four hosts. The upstream JavaScript comparisons above are separate. All hosts share the three Rust scenes and the prepared GLBs. Install the [mobile toolchains](mobile.md) on an Apple Silicon Mac. Boot an iOS simulator and an [arm64 Android emulator with host Vulkan](mobile.md#android-emulator-with-host-vulkan). Use their specific identifiers for `UDID` and `serial`. Start with `cargo tide bench examples` above to build the Wasm and prepare the assets.

```sh
cargo build --locked --release --features app --example compare_platforms
cargo tide build ios compare
TIDE_ANDROID_EMULATOR=1 cargo tide build android compare
xcrun simctl install "$UDID" target/mobile/TideCompare.app
adb -s "$serial" install --no-incremental -r target/mobile/TideCompare-emulator.apk

node tools/compare/platform-sweep.mjs "$UDID" "$serial"
```

The [sweep](../tools/compare/platform-sweep.mjs) runs the hosts sequentially, rotates the starting mode and checks the offline report. Keep the Mac idle during measurement. The mobile commands restart only `dev.tide3d.compare` on the selected simulator. The browser uses the current optimized `target/web` bindings and the prepared `target/compare` assets. Rebuild with `cargo tide build web` if the Wasm changed. Open `target/platforms/report.html` offline. The smoke test checks the viewer at two viewport sizes and saves `overview.png`. Each platform folder holds the raw timing JSON, RGBA8 captures and lossless PNGs. Mobile folders also contain full-display screenshots, which have different aspect ratios and are excluded from the pixel metrics.

Each scene uses `Auto`, `Direct` and `GpuDriven`. Each sweep runs the three settings and repeats them in reverse. Across three sweeps the first mode rotates so every setting occupies each position once. A new renderer starts each pass. Each pass renders ticks 181–300 into the same 768 × 512 format. It warms up for 24 frames, then measures eight batches of 12. A batch spans update, encoding, submission and one wait for queue completion, divided by 12. The separate CPU measurement ends at each submission and may include backpressure. We report nearest-rank P50 and P95 over 48 batches or 576 CPU samples per mode in the complete sweep. Loading, readbacks and presentation are outside both timers. These numbers describe throughput on one host with a shared GPU. They cannot predict physical phone performance, display FPS or isolated GPU time.

The renderer records the executed path at tick 300. After the timed region, a separate readback sums the high and low LOD instance counts. `instance_dispatches` measures the actual instance visibility dispatch count. `Masked` is the [iOS simulator fallback](driven.md#limits-and-counters) with a fixed number of vertex invocations.

Captures come from ticks 90, 221 and 420 in all three modes. The report checks draw and instance counts, compares the four platforms pairwise and requires identical RGB output across modes within each host for these full-detail scenes. It requires byte-identical RGBA readbacks and matching device metadata between sweeps. For a faster single sweep run `node tools/compare/platforms.mjs` once per host with arguments `ios "$UDID"`, `android "$serial"`, `macos` and `web`. Finish with `node tools/compare/platform-report.mjs` and `node tools/compare/platform-smoke.mjs`.

### Recorded four-platform run

See [current results](compare-platforms.json) and [the earlier two-mode run](compare-platforms-legacy.json). The offline report includes a historical comparison only when the host and adapter metadata match. The older baseline sampled 32 batches per cell with the default and direct paths. Treat small differences between runs as inconclusive.

Values below are ms/frame at P50, ordered **Auto / Direct / GPU request**. All four environments used the same M4. In the two mobile columns Auto chose direct drawing for all three scenes. On macOS and WebGPU it selected indirect draws for dynamic lights only.

| Scene | iPhone 16 simulator · Metal | Android 17 emulator · Vulkan | macOS · Metal | Chrome 159 · WebGPU |
| --- | ---: | ---: | ---: | ---: |
| Flower scatter | 1.733 / 1.647 / 1.786 | 2.444 / 3.003 / 2.820 | 1.501 / 1.496 / 1.709 | 1.456 / 1.360 / 1.581 |
| Render bundle | 1.021 / 1.057 / 2.485 | 1.546 / 1.661 / 2.223 | 0.774 / 0.816 / 1.215 | 0.558 / 0.653 / 2.144 |
| Dynamic lights | 3.476 / 3.607 / 3.471 | 3.406 / 3.604 / 3.224 | 2.611 / 3.204 / 2.625 | 2.635 / 3.048 / 2.738 |

On the Web bundle, the previous default GPU path measured 2.462 ms. The new GPU path used 15 visibility dispatches in place of 45 and measured 2.144 ms. The largest reduction came from selecting direct submission at 0.558 ms in Auto. All six Auto passes were faster than all six GPU passes by batch P50. Direct draws can cost more on geometry-heavy scenes. In dynamic lights, Auto performed one visibility dispatch at tick 300 and reused the other seven batches. Compared with the previous default run, iOS flower time rose 10.3%, iOS lights rose 2.7% and macOS lights rose 4.3%. Both versions of the iOS default used the same direct path. The old and new runs had different sampling orders and system load.

At tick 300 GPU visibility returned 4,001 of 4,001 instances for flowers, 2,925 of 4,010 for the bundle and 70 of 104 for lights on all four hosts. The simulator used `Masked` for explicit GPU requests. Its visible count describes the compacted list, while the actual fixed draw still invokes the full instance range. All 108 captures matched the previous default RGBA bytes on their own host. Cross-host RGB matched exactly on flowers and the bundle. The maximum lighting difference per frame was five of 393,216 pixels, each channel off by at most one.

## Scene contracts

| Official example at the pinned revision | Shared Rust scene | Common inputs and checks |
| --- | --- | --- |
| [webgl_instancing_scatter](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_instancing_scatter.html) | [instancing_scatter.rs](../examples/common/instancing_scatter.rs) | 2,000 stem and blossom pairs on a torus knot. Sample by triangle area, interpolate normals, grow, respawn and rotate. Both load the same Flower.glb. |
| [webgpu_performance_renderbundle](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgpu_performance_renderbundle.html) | [performance_renderbundle.rs](../examples/common/performance_renderbundle.rs) | Default static bundle, 4,000 meshes plus 10 instances, 15 geometries, seeded rotations, colors, scales and orbit. |
| [webgpu_lights_dynamic](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgpu_lights_dynamic.html) | [lights_dynamic.rs](../examples/common/lights_dynamic.rs) | 100 high-detail objects in ten rings, 50 reused PBR materials, a ground plane, center sphere, two moving point lights and their markers. |
| [webgl_geometry_cube](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_geometry_cube.html) | [geometry_cube.rs](../examples/common/geometry_cube.rs) | Unit cube, sRGB crate.gif, unlit material, 70° view, XYZ increments 0.005 and 0.01 radians per tick. Compare tick 78. |
| [webgl_instancing_dynamic](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_instancing_dynamic.html) | [instancing_dynamic.rs](../examples/common/instancing_dynamic.rs) | 100 × 100 boxes, edge3.jpg, heights, color waves and camera orbit. Compare tick 228. |
| [webgl_instancing_raycast](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_instancing_raycast.html) | [instancing_raycast.rs](../examples/common/instancing_raycast.rs) | 10 × 10 × 10 radius-0.5 icosahedra, 320 triangles each. Compare every timed nearest instance ID, including misses, then capture a center hit at tick 240 after the timed path. |

The three larger ports use the default configuration and camera motion. Their captures at ticks 90, 221 and 420 cover multiple orientations and a full flower lifetime. [The asset step](../tools/compare/advanced.mjs) reads literal geometry constructor arguments at the pinned revision. It writes vertices, normals and indices to a local GLB for Rust. It does not bake any colors, lights, instance placements, camera paths or animation into those meshes. A degenerate polyhedron receives a finite fallback normal. JS constructs the shapes at startup. Rust shares the same scene files between Wasm and the desktop.

Rendering strategies differ. The JS bundle disables frustum culling on each of the 4,000 static children and replays the recorded commands. The WebGPU frame counter excludes replayed draws. Compare `firstDraws` and `draws` before interpreting that number. Rust groups the instances into 15 draws and uses a two-band approximation of the toon material. Auto selects direct draws here. Request GPU visibility to compare the indirect variant. The lighting example keeps the original `DynamicLighting` module in JS. Tide3D draws eight batches, using its own GGX and highlight rolloff. Check the sphere and small highlights in the difference view. The flower port uses a Lambert knot, constant point illumination and two separately updated instance streams.

The [preparation script](../tools/compare/prepare.mjs) extracts upstream module code and instruments selected sections. It keeps the upstream scene, per-instance updates, material and ray intersection code. It swaps the DOM, timing, random inputs, camera controls, stats and GUI for the shared driver. Texture loading finishes before measurement. Both ports use a fixed seed (0x12345678), 60 logical ticks per second and 768 × 512 physical pixels. The three simpler examples each use one graphics draw. For cube and dynamic, the browser decodes the same image files for both. The Rust scene passes RGBA8 pixels to `App::set_texture`. The 10,000-box dynamic example uses GPU frustum culling. The smaller scenes can use direct drawing under Auto. No controls or benchmark snapshots are timed.

The dynamic case uses an analytic 3-second color cycle with 2-second sinusoidal transitions for seeking. It rewrites colors every tick and holds the camera up vector at +Y on both sides. The three.js side retains RoomEnvironment, PMREM and Neutral tone mapping. Tide3D approximates it with ambient and directional light and the standard shader's highlight rolloff. The two differ visibly, especially on box sides. Rust computes positions from the grid directly. The reference loop reads and decomposes each matrix before updating it. The picking case uses analytic orbit inputs and a fixed population. The Rust hemisphere material reproduces indirect diffuse shading only. The count slider from the official example is omitted.

## Reading the measurements

The [recorded run](compare-report.json) used Chrome 159 on an Apple M4 and hardware graphics acceleration. JS used WebGL 2 for the first four rows and WebGPU for the last two. Rust ran as Wasm on WebGPU. These are scene-level comparisons. The API, culling, batching, material math and CPU work can all affect the outcome.

| Scene | Lines, official JS / measured JS / Rust | FPS, JS / Rust | CPU update and submit P50 ms, JS / Rust | RGB mean absolute error out of 255 | Pixels over 16 in any channel |
| --- | ---: | ---: | ---: | ---: | ---: |
| Cube | 31 / 29 / 14 | 60 / 60 | 0.170 / 0.270 | 0.022 | 0.011% |
| Dynamic field | 112 / 93 / 63 | 60 / 60 | 2.410 / 1.505 | 12.756 | 68.774% |
| Raycast | 79 / 64 / 85 | 60 / 60 | 0.500 / 0.325 | 0.273 | 0.663% |
| Flowers | 156 / 133 / 122 | 60 / 60 | 0.845 / 1.025 | 1.101 | 4.162% |
| Render bundle | 153 / 106 / 44 | 60 / 60 | 2.090 / 0.345 | 1.409 | 6.797% |
| Moving lights | 177 / 121 / 115 | 60 / 60 | 1.165 / 0.400 | 1.636 | 2.782% |

For the two WebGPU scenes, each pass also includes six batches of 12 frames without animation callbacks. Each batch starts with a drained queue. Elapsed wall time through `GPUQueue.onSubmittedWorkDone()` divided by 12 includes CPU work and completion of GPU work. CPU and GPU work can overlap. This metric cannot isolate GPU execution time or predict display FPS.

| WebGPU scene | Batch ms/frame P50, JS / Rust | Batch ms/frame P95, JS / Rust | P50 change from JS |
| --- | ---: | ---: | ---: |
| Render bundle | 5.835 / 2.181 | 7.157 / 3.486 | −62.6% |
| Moving lights | 2.561 / 2.751 | 3.102 / 3.045 | +7.4% |

The static scene benefits from instancing and culling. In the lighting scene the CPU submits faster with Tide3D but the median batch takes longer. A separate run of the same build measured 4.733 / 1.793 ms for the bundle and 2.062 / 2.425 ms for lights. The direction held in both runs. Timing varied enough to warrant profiling on each target.

- **Code** counts nonempty lines except whole-line `//` comments. Official modules include browser setup and GUI. JS adaptations include the measurement wrapper. Shared Rust scenes exclude tests, native and Web hosts and a [13-line random sequence helper](../examples/common/advanced.rs) shared by the three larger ports. Geometry preprocessing, engine work and loading time are outside the scene metrics. The offline viewer exposes all three versions side by side with the counts.
- **Timing** uses two passes per engine in JS, Rust, Rust, JS order. Each pass opens a fresh context with one runtime, warms up for 24 ticks and measures 90 animation intervals. FPS is the reciprocal of the mean interval. Quantiles use nearest ranks. The display capped all six scenes near 60 FPS. Submission measures the synchronous update and render call before waiting for the next callback.
- **Memory** reports the larger of two post-GC CDP `Runtime.getHeapUsage` JS heap snapshots. The JSON also reports backing storage. Wasm linear memory shows the first pass's buffer capacity. These figures can overlap and do not measure process RSS, live Rust allocations or VRAM.
- **Correctness** compares screenshot RGB bytes including background. The table uses the primary capture, tick 221 for the three larger ports. Their nine captures had mean absolute errors from 0.948 to 2.417. [Regression checks](../tools/compare/bench.mjs) bound this error by scene, check high-error pixel fractions for all nine images, validate instance counts, GPU mode, browser errors and exact hit identity across 180 timed picks. The [native check](compare-native.json) matched Wasm RGB exactly on six images and differed by at most two total channel units per frame on the three lighting images on this machine.

## Adding a case

Pin a new upstream example, record asset provenance and define the camera, random sequence, input, expected counts and fixed frame first. Add the Rust scene to `examples/common`, its native executable and the [browser host](../examples/web/src/compare.rs). Extend the extractor, page controls and [benchmark](../tools/compare/bench.mjs) together. Review the difference image before accepting a new visual threshold. Keep upstream files in `target` and commit the small measurement report with notes about remaining discrepancies.

The [Flower model](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/models/gltf/Flower/README.md) is from Kenney’s Nature Pack (CC0 1.0), split and recolored by Don McCurdy. The original three.js code and derived ports credit the three.js authors under the [MIT notice](../tools/compare/THREE-LICENSE.txt). The dynamic example also credits [Cubescape by oosmoxiecode](https://oosmoxiecode.com/archive/js_webgl/cubescape/). The repository references upstream textures via the pinned checkout. Review individual asset terms before redistribution.
