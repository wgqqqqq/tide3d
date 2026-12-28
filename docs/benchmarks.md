# Performance checks

See the [GPU-driven benchmark](driven.md) for the 65,537-instance perspective test and [scene synchronization](objects.md) for per-edit upload checks. Those tests exercise the new App renderer. The island measurements below use the original box renderer.

Run `sh bench/run.sh /path/to/three.js` from the repository root on a machine with a working wgpu adapter. Use Node.js 22 and a stable Rust toolchain. The Bevy dependencies have their own manifest and lockfile so the engine and applications do not link a second engine. Both Rust workloads use release builds. Close other GPU-intensive workloads before measuring.

Open `target/results/report.html` for an offline chart. Switch between P50, P95 and P99, or compare the CPU, submit and wait phases of a frame. To compare repeated measurements, save all JSON files from each run in separate directories. Run `node bench/report.mjs results-a results-b` to write a combined chart to `results-a/report.html`. Keep measurements from busy hosts separate from controlled runs.

## Transform propagation and extraction

The [driver](../bench/run.mjs) loads the checked-in island and moves one named parent group containing 47 meshes. All implementations write all 898 world matrices into a preallocated float32 output in the original order. File parsing, model construction, color extraction for external renderers, drawing and presentation are outside this measurement.

- Tide3D changes the group matrix, updates the scene's instance cache and copies matrices out of the batch.
- three.js uses the source checkout. All local matrices are precomputed with automatic local recomposition disabled. Only the boat is marked dirty, then the scene propagates world matrices and writes them into a Float32Array. JS computes transforms with double-precision numbers.
- Bevy uses a World with Transform, GlobalTransform and ChildOf components. The standard dirty marking, parent propagation and independent transform systems run in sequence. A cached query writes the resulting matrices to their original slots. This includes Bevy schedule overhead without an app loop or renderer plugins.

Each implementation runs three rounds with the order rotated. Each round has 600 warm-up iterations followed by 3,000 measured iterations. Every round checks the first, middle and final outputs against three.js across all 14,368 components. A difference of 0.0001 or more fails the run. Read `target/results/transforms.json` for raw nanoseconds and nearest-rank P50, P95 and P99 in microseconds. Rust uses Instant and JavaScript uses process.hrtime.bigint. Timer overhead, the JS runtime and ECS scheduling matter for small scenes.

## Tide3D offscreen latency

[The GPU workload](../examples/frame_bench.rs) runs the animated reef model and the island replay independently into 1280 × 800 RGBA8 textures with 4× MSAA. Each workload warms up 30 frames and measures 180 frames. The island includes its shadow pass. The fish runs twice with identical geometry, motion and lighting. `fish` uses CPU skinning and vertex uploads. `fish_gpu` samples joint matrices on the CPU and deforms vertices on the GPU. An unsupported GPU yields `null` for that run. The workloads run sequentially, so repeat the experiment to check sensitivity to host load.

The [culling check](culling.md) writes `cull.json` and `cull-large.json` for two synthetic grids with the same visible content. The chart displays their P50 and P95 values independently from the 1280 × 800 runs. Results with GPU culling unavailable are omitted from the table.

After every frame the host waits for queue completion. `target/results/frames.json` records CPU update, encoding and submission, host wait and total wall time in milliseconds. The phases have independent percentile distributions. Do not add percentiles. Waiting includes scheduling overhead. This measurement excludes a window compositor, readback and presentation, and cannot establish displayed FPS or isolated GPU time.

Only the CPU transform test currently compares engines. Full rendering comparisons still need equivalent materials, lights, shadows, sample counts, backend, image checks and presentation rules across engines. Record thermal conditions, memory and time to interaction before making device-level performance claims.
