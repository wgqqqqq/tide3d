# three.js example comparisons

The [comparison page](../examples/compare/index.html) advances the upstream scene and the Rust port with the same clock, viewport and input. The benchmark runs each implementation separately. This lets us compare development effort, check the images and find expensive frames without charging one runtime for the other's work.

![Two dynamic fields rendered on the same tick](compare.png)

## Reproduce

Use Rust with the [Web tools](runner.md), Git and Node.js 22 or later. Place a three.js Git checkout next to Tide3D or set `THREE_DIR`. The runner uses `git show` at [9f75186](https://github.com/mrdoob/three.js/tree/9f75186752b0f456519e854f49f326e368bfa956), package version 0.188.0. An existing checkout can stay on any branch containing that Git object. If you have no checkout yet, a blob-filtered clone avoids checking out the example asset tree.

```sh
git clone --filter=blob:none --no-checkout https://github.com/mrdoob/three.js.git ../three.js
```

The following commands run from the Tide3D root. Chrome with WebGL 2 and WebGPU is needed for live comparison. The automated tests additionally need Playwright. The runner looks for a local or global installation and uses installed Chrome or Playwright Chromium. For explicit paths set `PLAYWRIGHT_PATH` to the absolute Playwright module file and `CHROME_PATH` to a browser executable. The recorded run used Playwright 1.58.2.

```sh
cargo tide compare
# Open http://127.0.0.1:8047/ and leave it running.
# In another terminal, to populate the measurements and difference images
cargo tide bench examples
node tools/compare/smoke.mjs
```

Refresh the comparison page after measuring. It displays the results for that build even on a different viewing device. The build key covers the Wasm and bindings, input harness, measurement script, three.js revision and instrumented scene modules. Changing those inputs invalidates the table on the next build. `target/compare/` is a local static distribution. `target/compare-results/` also includes timing samples, the hit sequence, PNG captures and fourfold-amplified differences. A failed run exits nonzero. Performance values are observations, never CI pass criteria.

For a native window, prepare the textures once using either Web command. The native cube decodes GIF and the dynamic field decodes JPEG. The third example only needs Rust.

```sh
cargo tide run desktop geometry_cube
cargo tide run desktop instancing_dynamic
cargo tide run desktop instancing_raycast
```

## Scene contracts

| Official example at the pinned revision | Shared Rust scene | Common inputs and checks |
| --- | --- | --- |
| [webgl_geometry_cube](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_geometry_cube.html) | [geometry_cube.rs](../examples/common/geometry_cube.rs) | Unit cube, sRGB crate.gif, unlit material, 70° view, XYZ increments 0.005 and 0.01 radians per tick. Compare tick 78. |
| [webgl_instancing_dynamic](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_instancing_dynamic.html) | [instancing_dynamic.rs](../examples/common/instancing_dynamic.rs) | 100 × 100 boxes, edge3.jpg, heights, color waves and camera orbit. Compare tick 228. |
| [webgl_instancing_raycast](https://github.com/mrdoob/three.js/blob/9f75186752b0f456519e854f49f326e368bfa956/examples/webgl_instancing_raycast.html) | [instancing_raycast.rs](../examples/common/instancing_raycast.rs) | 10 × 10 × 10 radius-0.5 icosahedra, 320 triangles each. Compare every timed nearest instance ID, including misses, then capture a center hit at tick 240 after the timed path. |

The [preparation script](../tools/compare/prepare.mjs) extracts upstream module code and instruments selected sections. It keeps the upstream scene, per-instance updates, material and ray intersection code. It swaps the DOM, timing, random inputs, camera controls, stats and GUI for the shared driver. Texture loading finishes before measurement. Both ports use a fixed seed (0x12345678), 60 logical ticks per second, 768 × 512 physical pixels, and one graphics draw per scene. The browser host decodes the same image files for both. The Rust scene passes RGBA8 pixels to `App::set_texture`. The Rust GPU path uses full-detail indirect drawing and frustum culling. No controls or benchmark snapshots are timed.

The dynamic case uses an analytic 3-second color cycle with 2-second sinusoidal transitions for seeking. It rewrites colors every tick and holds the camera up vector at +Y on both sides. The three.js side retains RoomEnvironment, PMREM and Neutral tone mapping. Tide3D approximates it with ambient and directional light and the standard shader's highlight rolloff. The two differ visibly, especially on box sides. Rust computes positions from the grid directly. The reference loop reads and decomposes each matrix before updating it. The picking case uses analytic orbit inputs and a fixed population. The Rust hemisphere material reproduces indirect diffuse shading only. The count slider from the official example is omitted.

## Reading the measurements

The [recorded run](compare-report.json) used Chrome 159 on an Apple M4 with hardware WebGPU and 4× MSAA on both sides. JS ran on WebGL 2 and Rust ran as Wasm on WebGPU. The comparison includes different APIs and different work performed per frame. It cannot establish a language speed ratio.

| Scene | Source lines, original JS / adapted JS / shared Rust | FPS, JS / Rust | CPU update and submit P50 ms, JS / Rust | RGB mean absolute error out of 255 | Pixels over 16 in any channel |
| --- | ---: | ---: | ---: | ---: | ---: |
| Cube | 31 / 29 / 14 | 60 / 60 | 0.2 / 0.3 | 0.022 | 0.011% |
| Dynamic | 112 / 93 / 63 | 60 / 60 | 2.1 / 1.0 | 12.756 | 68.774% |
| Raycast | 79 / 64 / 85 | 60 / 60 | 0.3 / 0.3 | 0.273 | 0.663% |

- **Code** counts nonempty lines except whole-line `//` comments. The upstream module includes host setup. Rust excludes tests and the window and browser hosts. Adapted JS includes its measurement wrapper. The page opens the unmodified upstream script and shared Rust scene for inspection.
- **Timing** uses two passes per engine in JS, Rust, Rust, JS order. Each pass opens a fresh context with one runtime, warms up for 24 ticks and measures 90 successive animation intervals. FPS is the reciprocal of the mean interval. Quantiles use nearest ranks. Callback cadence can be capped by display refresh. CPU update and submission time excludes the subsequent frame wait, and is subject to the browser timer resolution. Native GPU latency needs a separate synchronized test.
- **Memory** reports the larger of two post-GC CDP `Runtime.getHeapUsage` JS heap snapshots. The JSON also reports backing storage. Wasm linear memory shows the first pass's buffer capacity. These figures may overlap. They do not measure total RSS, live Rust allocations or VRAM. For the dynamic field the JS heaps were 3.31 and 1.18 MiB respectively. Rust also reserved 3.31 MiB of Wasm linear memory.
- **Correctness** compares composited screenshots pixel by pixel in sRGB bytes, including the background. Coarse error limits are 4, 30 and 3 respectively, chosen as regression alarms for these three ports. The dynamic case has deliberately wider tolerance. The runner checks source instance counts and one draw, GPU mode, browser errors, and exact hit identity across 180 timed picks. The recorded path reached 22 distinct IDs per pass.

## Adding a case

Pin a new upstream example, record asset provenance and define the camera, random sequence, input, expected counts and fixed frame first. Add the Rust scene to `examples/common`, its native executable and the [browser host](../examples/web/src/compare.rs). Extend the extractor, page controls and [benchmark](../tools/compare/bench.mjs) together. Review the difference image before accepting a new visual threshold. Keep upstream files in `target` and commit the small measurement report with notes about remaining discrepancies.

The original three.js code and derived ports credit the three.js authors under the [MIT notice](../tools/compare/THREE-LICENSE.txt). The dynamic example also credits [Cubescape by oosmoxiecode](https://oosmoxiecode.com/archive/js_webgl/cubescape/). The repository references upstream textures via the pinned checkout. Review individual asset terms before redistribution.
