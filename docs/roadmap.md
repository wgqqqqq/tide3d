# Scope and next milestones

Lighthouse Island runs in a desktop window and on a browser canvas. The hosts share one Rust simulation, renderer and shader set. Each host owns its event loop, clock and GPU surface. An offscreen test exercises the interface for embedding in another application.

## Starting point

The original island fixture has 898 visible cubes with 33 base colors. It uses a single instance batch drawn once into a shadow map and once into the color target. The scene graph is append-only. Transform changes invalidate descendants. A flat batch is rebuilt after edits and reused on reads. The renderer compares CPU snapshots to find a single upload span, so distant edits can include unchanged instances. This is a first implementation for small scenes.

| Path | Initial verification |
| --- | --- |
| macOS arm64, Metal | An eight-frame desktop smoke run verified the initial upload and seven 3,196-byte updates. Offscreen RGBA and BGRA at 1440 × 900, portrait RGBA at 455 × 675. Direct and NSH frame paths produced zero differing pixels at all three settings. |
| Native Metal and Chrome WebGPU on the same Mac | The native window presented the starting pose and 156 steering steps. Chrome used an Apple hardware adapter. All 16 final transform elements matched with a maximum absolute difference of 0. The [replay test](../tools/web-parity.md) allows 0.00001 per element. |
| Chrome input and layout | Verified keyboard, mouse, touch emulation, pinch, interrupted replay, docking, reset, resizing and a simulated missing WebGPU API. A 2× mobile viewport rotated between 390 × 844 and 844 × 390 CSS pixels. Physical phones still need tests. |
| three.js 189dev fixture | Compared all 14,368 world matrix entries. Maximum absolute error was 8.81 × 10⁻⁷. |
| Wasm, iOS, Android, Windows and Linux | Rust library and optional NSH adapter checked separately for each target. Only Wasm has run the game among these targets. Native mobile, Windows and Linux still need runtime tests. |

The offscreen test constructs NSH frames directly. It does not exercise a complete NSH application. The pixel comparison uses the same Tide3D shader in both paths. The browser test compares simulated movement and checks that the scene is visible. Cross-backend pixel fidelity and performance relative to three.js remain unmeasured.

To reproduce the cross-target checks, install the Rust standard library for each target using rustup, then run `sh tools/check-targets.sh`. Separate Cargo invocations isolate native-only Tokio networking features from the browser build.

## Milestones

1. **A second live host (complete).** The WebGPU canvas shares [game state and movement](../examples/common/game.rs) with the desktop example. One steering trace runs through both hosts and ends in open water so docking cannot hide a movement error.
2. **A real asset.** Add indexed meshes and perspective cameras. Import one animated glTF asset, define resource ownership and test repeated loading and removal. Measure the cost of scene extraction before changing the storage model.
3. **Mobile and embedding.** Run a native Android Vulkan build and an iOS Metal build. Mount and unmount an interactive view inside an NSH app. Verify suspend, restore, rotation, device loss and input routing.
4. **Performance and compatibility.** Replay the same workload against optimized three.js and an existing Rust renderer with identical resolution, lighting and sampling. Report time to first interaction, P50/P95/P99 frame times, peak memory, build size and sustained device behavior. Use these measurements to choose where to invest.

## Constraints for contributors

Keep platform APIs and GPU dependencies out of `tide3d-core`. Keep host submission and readback outside the renderer. Add reference fixtures for supported three.js behavior and report unsupported object types explicitly. Record which targets were compiled and which were run on real hardware.
