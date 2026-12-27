# Scope and next milestones

The first use case is a game that can run in a window, in a view owned by an existing application, and on a browser canvas. Those hosts should drive the same simulation and rendering code. Each host owns its event loop, clock and GPU surface.

## Starting point

The original island fixture has 898 visible cubes with 33 base colors. It uses a single instance batch drawn once into a shadow map and once into the color target. The scene graph is append-only. Transform changes invalidate descendants. A flat batch is rebuilt after edits and reused on reads. The renderer compares CPU snapshots to find a single upload span, so distant edits can include unchanged instances. This is a first implementation for small scenes.

| Path | Initial verification |
| --- | --- |
| macOS arm64, Metal | An eight-frame desktop smoke run verified the initial upload and seven 3,196-byte updates. Offscreen RGBA and BGRA at 1440 × 900, portrait RGBA at 455 × 675. Direct and NSH frame paths produced zero differing pixels at all three settings. |
| three.js 189dev fixture | Compared all 14,368 world matrix entries. Maximum absolute error was 8.81 × 10⁻⁷. |
| Wasm, iOS, Android, Windows and Linux | Rust library and optional NSH adapter checked separately for each target. Packaging, presentation, input, GPU support and device recovery still need runtime tests. |

The offscreen test constructs NSH frames directly. It does not exercise a complete NSH application. The pixel comparison uses the same Tide3D shader in both paths. No three.js performance or material fidelity claim follows from it.

To reproduce the cross-target checks, install the Rust standard library for each target using rustup, then run `sh tools/check-targets.sh`. Separate Cargo invocations isolate native-only Tokio networking features from the browser build.

## Milestones

1. **A second live host.** Run the island on a WebGPU canvas with pointer input and resize. Share game state and movement with the desktop example. Replay one steering trace through both hosts and compare the final boat transform.
2. **A real asset.** Add indexed meshes and perspective cameras. Import one animated glTF asset, define resource ownership and test repeated loading and removal. Measure the cost of scene extraction before changing the storage model.
3. **Mobile and embedding.** Run a native Android Vulkan build and an iOS Metal build. Mount and unmount an interactive view inside an NSH app. Verify suspend, restore, rotation, device loss and input routing.
4. **Performance and compatibility.** Replay the same workload against optimized three.js and an existing Rust renderer with identical resolution, lighting and sampling. Report time to first interaction, P50/P95/P99 frame times, peak memory, build size and sustained device behavior. Use these measurements to choose where to invest.

## Constraints for contributors

Keep platform APIs and GPU dependencies out of `tide3d-core`. Keep host submission and readback outside the renderer. Add reference fixtures for supported three.js behavior and report unsupported object types explicitly. Record which targets were compiled and which were run on real hardware.
