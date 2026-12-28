# Complex scenes on four hosts

The same [three Rust workloads](../examples/common/complex.rs) run on macOS Metal, Chrome WebGPU, iOS Simulator Metal and Android Emulator Vulkan. The suite measures Tide3D across hosts. The [three.js examples](compare.md) have a separate upstream JavaScript baseline.

| Workload | Asset and update | What the report checks |
| --- | --- | --- |
| `sponza` | [Intel Sponza 2022](architecture.md), original geometry with flat, opaque material factors. Move the camera through the aisle. | 3,747,018 triangles, 405 batches. One shared visibility dispatch on the grouped path. 405 color commands remain, including any with a zero instance count. |
| `actor_parade` | [A moving school](../examples/common/actor_parade.rs) with independent playback offsets, rates and transforms. The low-detail rig comes from `node tools/reef.mjs --crowd`. | 10,000 animated fish, five joints and 166 triangles per fish, one skinned draw plus scenery. GPU pose sampling and skinning run independently of the ordinary instance path. A full update streams 680,000 placement bytes. |
| `world_stream` | [A forest road](../examples/common/world_stream.rs) using a floating origin, deterministic procedural vegetation pages and a bounded GPU terrain pool. | 81 live cells, 106 vegetation pages, active terrain eviction and uploads during measurement. The input is generated in memory. Disk and network latency are outside this test. |

## Reproduce

Start with the [comparison tools](compare.md), [mobile SDKs](mobile.md) and the [Intel geometry preparation](architecture.md). Keep the archive credits beside the generated assets. Set `UDID` to one booted iOS simulator and `serial` to one running arm64 Android emulator with host Vulkan. The runner installs local comparison builds and restarts only their comparison apps. It overwrites local reports in `target/complex`.

```sh
python3 tools/architecture.py
cargo tide bench examples
node tools/compare/complex.mjs "$UDID" "$serial"
node tools/compare/complex-smoke.mjs
```

Use `--skip-build` after the identifiers to reuse already-installed builds. Set `TIDE_COMPLEX=1` when building or invoking individual comparison hosts. Without that flag the original sweep and small mobile packages are still available. The phone viewer loads one scene at a time. Touch the right third for the next available scene, middle for playback and left for a preset frame.

The offline `report.html` has a synchronized frame selector, per-scene relative timing bars and a split view against macOS. `metrics.csv` and `summary.json` contain aggregate measurements. Each host directory has raw sample arrays, three offscreen RGBA8 files and lossless PNGs per workload. Mobile screen captures include system UI and use the display aspect ratio. See [device collection](devices.md) to build and export physical phone measurements separately.

## Measurement and interpretation

* Each host runs two Auto passes per workload at 768 × 512. Each pass starts with a new renderer, warms ticks 182–189 and measures 190–221 inclusive. Tick 221 crosses a streaming cell. Preset captures at 221, 90 and 420 run after the first timed pass. Asset preparation, initial uploads, presentation, diagnostics and readbacks are excluded.
* Every four frames the harness waits for queue completion. Wall samples are milliseconds per frame in that batch. P50 and P95 use nearest ranks over 16 samples, so P95 here is the slowest batch. CPU samples include update, encoding and submission, with 64 samples per host and workload. These short runs measure warm throughput. They cannot establish sustained phone FPS, GPU execution time or thermal stability.
* `draws` in the raw pass counts ordinary color calls. The summary adds terrain and crowd color calls. The ordinary `path` may be Direct while the GPU still animates the school. `visible` counts compacted actors for the school and ordinary visible instances otherwise. It is null without an indirect counter. `dispatches` counts ordinary geometry visibility passes, excluding skinning and terrain.
* `details.metrics` records primitive count, placements, assets and GLB bytes for the building. For the school it records actors, joints, triangles per fish and full placement bytes. For the road it records active regions, resident vegetation pages, their payload bytes and lifetime evictions. Lifetime counts include seeks. `details.terrain` reports last-frame GPU paging separately.
* RGB error is the mean absolute difference across three 8-bit channels and every pixel relative to macOS at the same tick. The report also counts pixels with any channel difference above 16. It rejects incomplete, repeated, near-empty or mismatched captures and checks scene-specific counters before publishing measurements. Camera motion and fixture determinism have independent Rust tests.

## Reference run

The [summary](complex-report.json) covers a single short sweep on an Apple M4 with macOS 27.2.1 and Chrome 159. The mobile hosts are an iPhone 16 simulator running iOS 18.6 and an Android 17 arm64 emulator with GFXStream. Units are P50 / P95 milliseconds per frame in a four-frame batch.

| Scene | macOS | WebGPU | iOS simulator | Android emulator |
| --- | ---: | ---: | ---: | ---: |
| Sponza | 2.674 / 4.513 | 2.791 / 3.998 | 6.226 / 12.577 | 5.537 / 7.851 |
| School | 2.979 / 3.819 | 2.570 / 4.314 | 3.941 / 4.855 | 7.789 / 18.600 |
| Forest road | 1.310 / 3.148 | 1.244 / 2.183 | 4.069 / 5.564 | 4.252 / 9.433 |

The indirect hosts agreed at tick 221 on 122 visible building primitives and 9,069 visible fish. The iOS simulator fell back to direct drawing for the building and terrain and full-population GPU skinning for the crowd. Its 81 terrain draws became one indirect draw on the other hosts. All four uploaded 114,112 terrain bytes and evicted 14 terrain pages in the last measured frame.

The largest frame-average RGB difference was 0.01694 levels or less, on the iOS simulator school. Isolated pixels can differ substantially. For example, 43 pixels in its tick 420 image had a channel difference above 16 and the largest channel difference was 113. The primary performance concern is Android crowd submission. CPU P50 was 6.873 ms on the emulator, alongside 680,000 bytes of placement writes per frame. Test GPU-side procedural movement and verify on physical hardware before assigning a cause.

## Drive the same road

```sh
cargo tide run desktop relay
cargo tide run web relay
# To package the last release Web build as a single offline HTML file
node tools/compare/relay-pack.mjs
node tools/compare/complex-smoke.mjs --relay
```

[Alpine Relay](../examples/relay.rs) is an original 1,200 m course. Tap W or Up to start, hold to accelerate, brake with S or Down and steer with A/D or the arrows. Collect 12 gold diamonds and press Enter to reset. The desktop and browser hosts run the same Rust game. The browser adds a timer, score and touch controls. Open `target/relay.html` with WebGPU enabled after packaging.

The driving example reuses the benchmark's terrain, local coordinates and page cache. Only the fixed-tick camera run belongs to the four-host timing suite. The interactive game, scoring and HUD have their own smoke tests.

## Reference cases and gaps

* [Leon Lin's driving post](https://x.com/LexnLin/status/2135779173344194869) describes a procedural three.js forest made with Opus 5.6, quoted by [Sector](https://www.sector.sk/novinka/336321/pozrime-sa-ako-postupuje-generovanie-hier-v-gpt-a-claude.htm). The Tide3D version exercises moving through densely instanced scenery. A stronger follow-up would stream textured vegetation from storage and measure missed page deadlines.
* [Oguz's runner](https://x.com/oguzsai/status/2133419415991377976) is attributed to Astra 6.3 and three.js by [AIGAMEHOT](https://aigamehot.com/items/cx1ho6ou9f3188yrcnw921gll). The offline trial checks keyboard and touch input, pickups and restart. A useful next test would vary frame pacing while replaying the same input sequence.
* The [Storm Run author repository](https://github.com/StarKnightt/storm-run) identifies Astra and three.js and describes sharing surface motion between a boat and the renderer. A future benchmark could compare the sampled water heights used by physics and rendering on all hosts. That effect remains unimplemented here.

The original X posts were inaccessible during verification. Model use is self-reported or attributed by the linked sources. These cases informed feature selection. All road, vehicle, checkpoint and gameplay code here was authored for Tide3D.
