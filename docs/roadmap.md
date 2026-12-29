# Scope and next milestones

[Architecture RFC v1](architecture-rfc-v1.zh-CN.md) sets the release order. Alpha-1 proves the TypeScript authoring and agent verification loop on macOS and Web. Alpha-2 prioritizes a [single JS or TS game](gameplay-foundations.zh-CN.md) that agents can write once for native desktop, iOS, Android and Web. The engine and its hosts absorb platform differences. Further autonomous diagnosis and repair tooling is deferred. Beta validates rendering quality and performance at matched workloads. See the [Alpha-1 task breakdown and reproducible checks](alpha-1.zh-CN.md). The following subsystem records and benchmarks support those milestones.

Lighthouse Island runs in a desktop window, on a browser canvas and on an iOS simulator. Reef exercises animated triangle meshes in a desktop window, a browser, and an NSH GPU view. The hosts share one Rust simulation, renderer and shader set. Each host owns its event loop, clock and GPU surface. An offscreen test exercises the interface for embedding in another application.

[Skybreak](../examples/skybreak/README.md) exercises a Rust capsule controller, a moving support, multi-touch actions, scoped level resources and skinned PBR rendering. [Validation](alpha-2-skybreak.zh-CN.md) covers Web and macOS gameplay, both mobile builds and iOS simulator resume. A physical handset playthrough remains open.

[Pocket City](alpha-2-pocket-city.zh-CN.md) tests fixed-step navigation, packed instance transforms, independent matrix and color updates, and direct drawing into an embedded NSH target. Engine capability and performance now take priority. The [regional scaling test](alpha-2-city-scale.zh-CN.md) uses 10,000 and 100,000 simulated agents with shared topology. The [resident stream test](alpha-2-resident.zh-CN.md) compares compact GPU streams, retained scenes and adaptive scheduling against a matched native control and WKWebView. It measures the cost of explicit JavaScript matrix transfers, Rust-owned instance generation and view filtering separately. The [GPU delta update test](alpha-2-delta.zh-CN.md) checks lossless pose edits, automatic invalidation of retained scenes and the cost of rebuilding visibility lists. See the [engineering plan](engine-plan.zh-CN.md) for the current priorities.

## Current architecture

The [runtime](runtime.md) connects fixed-step games, world partitioning and resource budgets to the same application facade. The perspective graph schedules optional occlusion, visibility and [crowd animation](crowd.md). Static [meshlets](meshlets.md) have their own depth benchmark. See the [staged plan](engine-plan.zh-CN.md) for acceptance criteria and subsequent integration.

## Runtime work

The four workstreams share a [workspace runner](runner.md). Each row lists an implemented slice and the next testable improvement.

| Area | Implemented | Next validation |
| --- | --- | --- |
| GPU | [GPU-driven perspective rendering](driven.md), [two-frustum island drawing](culling.md) and [compute skinning](skinning.md) | Test [million-instance scans](million.md) on other GPUs, evaluate tail latency and profile larger mesh clusters. |
| Game world | [Object hierarchy, compact instance sets and incremental updates](objects.md), [fixed simulation, triggers and indexed nearby queries](world.md) | Compare a spatial broad phase with the current collision scan during moving and despawning workloads. |
| Assets | [Model loading](models.md), [materials and lights](lighting.md), [reusable geometry](geometry.md), [native background GLB decode and budgeted publication](resources.md) | Bound GPU upload sizes, connect animated placements to tile lifetime and profile browser decode latency. |
| Hosts | [Standalone app generation, desktop and browser frame loops](runner.md) | Exercise the same object scene on mobile. Validate Vulkan presentation on Android and test rotation and suspend on devices. |

The new island mission completed on macOS Metal and Chrome WebGPU. Both produced pickups at steps 63, 247 and 509 and docked at step 663. The final matrices were identical. This verifies input timing and the completion state. The separate free-sailing replay below checks movement away from the docking snap.

## External reference scenes

The [three.js comparison](compare.md) covers texture sampling, animated instances and picking. The next image-quality gap is the dynamic field's room environment lighting and tone mapping. The [Khronos suite](khronos.md) records specific missing features for vertex colors, normal textures and morph animation. Keep each case as an expected rejection until its visual behavior can be checked. The [Intel Sponza traversal](architecture.md) measures many distinct batches with simplified materials. A fourth path measures current-frame Hi-Z. Future tests should measure texture residency and clustered color draws along the same path.

## Starting point

The original island fixture has 898 visible cubes with 33 base colors. It uses a single instance batch drawn once into a shadow map and once into the color target. The scene graph is append-only. Transform changes invalidate descendants. The original renderer compares CPU snapshots to find a single upload span, so distant edits can include unchanged instances. This is a first implementation for small scenes.

| Path | Initial verification |
| --- | --- |
| macOS arm64, Metal | An eight-frame desktop smoke run verified the initial upload and seven 3,196-byte updates. Offscreen RGBA and BGRA at 1440 × 900, portrait RGBA at 455 × 675. Direct and NSH frame paths produced zero differing pixels at all three settings. |
| Native Metal and Chrome WebGPU on the same Mac | The native window presented the starting pose and 156 steering steps. Chrome used an Apple hardware adapter. All 16 final transform elements matched with a maximum absolute difference of 0. The [replay test](../tools/web-parity.md) allows 0.00001 per element. |
| Chrome input and layout | Verified keyboard, mouse, touch emulation, pinch, interrupted replay, docking, reset, resizing and a simulated missing WebGPU API. A 2× mobile viewport rotated between 390 × 844 and 844 × 390 CSS pixels. Physical phones still need tests. |
| three.js 189dev fixture | Compared all 14,368 world matrix entries. Maximum absolute error was 8.81 × 10⁻⁷. |
| Animated glTF 2.0 | Khronos validator reported zero errors and warnings for the generated GLB. The desktop smoke test presented 16 animated frames. In Chrome, seek, playback, camera, resize and scene navigation passed. The reference pose test compared 270 position components with three.js 189dev, with a maximum absolute error of 1.544 × 10⁻⁶. |
| NSH 0.11 | Eight animated offscreen frames matched direct rendering byte for byte across pause, yaw, resume, remount and resize. Releasing and reloading the GPU mesh reproduced the final frame. |
| iOS | Native app linked and displayed both free sailing and the buoy mission via Metal on an iPhone 16 simulator running iOS 18.6. The host requests limits compatible with that adapter. Device and simulator targets checked. |
| Android | An arm64 debug APK was built. Signature and 16 KiB alignment checks passed. The emulator reported an HVF problem and never came online. Vulkan presentation is unverified. |
| Wasm, iOS, Android, Windows and Linux | Rust library and optional NSH adapter checked separately for each target. Windows, Linux and physical mobile devices still need runtime tests. |

The offscreen test constructs NSH frames directly. It does not exercise a complete NSH application. The pixel comparison uses the same Tide3D shader in both paths. The browser test compares simulated movement and checks that the scene is visible. The [benchmark](benchmarks.md) compares CPU scene updates with three.js and Bevy. Cross-backend pixel fidelity and complete rendering comparisons remain unmeasured.

To reproduce the cross-target checks, install the Rust standard library for each target using rustup, then run `sh tools/check-targets.sh`. Separate Cargo invocations isolate native-only Tokio networking features from the browser build.

## Historical subsystem milestones

1. **A second live host (complete).** The WebGPU canvas shares [game state and movement](../examples/common/game.rs) with the desktop example. One steering trace runs through both hosts and ends in open water so docking cannot hide a movement error.
2. **A real asset (complete).** [Reef](assets.md) uses indexed meshes, a perspective camera, base-color textures and an animated skeleton. Tests cover CPU allocation reuse, image lifetime and GPU resource replacement. The transform benchmark measures scene extraction.
3. **Mobile and embedding (in progress).** Run on Android Vulkan and physical iOS hardware. Validate native touch, suspend, restore, rotation, device loss and input routing on each. Exercise mounting and interaction inside the [NSH app](nsh.md).
4. **Performance and compatibility (in progress).** Replay the same workload against optimized three.js and an existing Rust renderer with identical resolution, lighting and sampling. Report time to first interaction, P50/P95/P99 frame times, peak memory, build size and sustained device behavior. Use these measurements to choose where to invest.

## Constraints for contributors

Keep platform APIs and GPU dependencies out of `tide3d-core`. Keep host submission and readback outside the renderer. Add reference fixtures for supported three.js behavior and report unsupported object types explicitly. Record which targets were compiled and which were run on real hardware.
