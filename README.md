# Tide3D

A small, embeddable Rust 3D engine. The desktop and WebGPU examples run the same Rust game, scene graph, renderer and shaders. Each host controls its window or canvas, input, scheduling and presentation.

[中文快速开始](docs/zh-CN.md) · [Roadmap](docs/roadmap.md) · [Scene graph](crates/tide3d-core/src/lib.rs) · [Renderer](src/render.rs)

## Collect three buoys and sail home

![Buoy run in Chrome with WebGPU](docs/mission.png)

Run these from the repository root with stable Rust. The [workspace CLI](docs/runner.md) lists installed platform tools and starts the mission by default.

```sh
cargo tide doctor
cargo tide run desktop
```

Steer with **WASD** or the arrow keys. Collect the three striped buoys in any order, then sail back to the wooden pier. Drag to orbit and press **R** to restart. Use `cargo tide run web` after the [browser setup](#browser) and open [Buoy run](http://127.0.0.1:8042/?mission). The replay button demonstrates the whole route. Use `cargo tide run desktop island` for free sailing.

[World and triggers](docs/world.md) · [GPU culling](docs/culling.md) · [Compute skinning](docs/skinning.md) · [Resource loading](docs/resources.md)

![Reef running in Chrome with WebGPU](docs/reef.png)

## Inspect an animated model

Run `cargo tide run desktop reef` to inspect a textured, skinned GLB. Drag to orbit, scroll to zoom, press **Space** to pause, or **R** to reset. In a browser, [build the web examples](#browser) and open [Reef](http://127.0.0.1:8042/reef.html). Drag the timeline to examine any pose.

[Animated mesh API and limitations](docs/assets.md) · [Native mobile builds](docs/mobile.md) · [NSH example](docs/nsh.md) · [Performance checks](docs/benchmarks.md)

## Sail to the pier

![Lighthouse Island running in Chrome with WebGPU](docs/web-island.png)

Use a recent stable Rust toolchain. The island ships with the repository. Neither host needs Node.js or a three.js checkout to run.

### Desktop

The native example needs a display and a wgpu-compatible GPU.

```sh
cargo run --locked --example island
```

Steer the sailboat to the wooden pier. **WASD** or the arrow keys move relative to the camera. Drag with the left mouse button to orbit, scroll to zoom, press **R** to reset and **Esc** to exit. The title changes when you dock.

### Browser

Install the Wasm target and matching wasm-bindgen CLI once. Run the following from the repository root.

```sh
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.130 --locked
cargo tide run web island
```

Open [the island on localhost](http://127.0.0.1:8042/) in a WebGPU browser. The build is self-contained. Serve it on loopback or over HTTPS. Opening the HTML file directly will not load the Wasm module.

Use the same steering controls or drag the on-screen stick. Drag on the sea to orbit and pinch to zoom. **航线回放** replays 156 simulation steps and hands back control just before docking. Hold **Left** to finish. The [shared Rust simulation](examples/common/game.rs) advances at 60 Hz, independently of the display refresh rate.

## Build a scene in Rust

```rust
use tide3d::{Mat4, Scene, Vec3};

let mut scene = Scene::new();
let boat = scene.group(None, "boat", Mat4::IDENTITY);
let mast = Mat4::from_scale(Vec3::new(0.1, 2.0, 0.1));
scene.cube(Some(boat), "mast", mast, [255, 198, 72]);
scene.set_local(boat, Mat4::from_translation(Vec3::X));
assert_eq!(scene.instances()[0].matrix[12], 1.0);
```

- **tide3d-world** manages generational entity IDs, fixed steps, XZ obstacles and trigger entry events. It depends only on `tide3d-core`.
- **tide3d-assets** shares versioned resources by key, deduplicates loads and retains the last valid revision after a failed replacement. Native files have an optional I/O worker.
- **tide3d-core** holds the append-only graph, local transforms, inherited visibility and a narrow three.js JSON importer. It has no GPU or window dependencies. A cached instance slice is the boundary between simulation and rendering.
- **tide3d** re-exports the core and wgpu. Call `Renderer::sync` after editing the scene, then `Renderer::draw` with a camera and a host-owned `Frame`. The host submits once per view update. The renderer reuses GPU buffers and writes the span between the first and last changed instances.
- **nsh** is optional. Its [GpuRenderer adapter](src/nsh.rs) accepts a static, shareable snapshot and records commands on the host's encoder. The offscreen example exercises the adapter without launching a Native Shell app.
- **tide3d-gltf** decodes an in-memory GLB and samples the first animation into reusable mesh buffers. The [indexed mesh renderer](src/mesh.rs) accepts those meshes or your own vertices and indices. It supports a perspective camera, embedded sRGB color maps and metallic-roughness factors. The [animated NSH view](examples/nsh-reef) supports pause, orbit and remount.

The island renderer draws opaque unit boxes with per-instance color, an orthographic camera, directional shadows and 4× MSAA. It expects an RGBA8Unorm or BGRA8Unorm target. Use positive scales without shear. The scene importer reads one shared unit BoxGeometry, Scene, Group, Mesh, visibility, matrices and the base color of opaque MeshStandardMaterial objects. The glTF path is independent of the three.js JSON importer. General three.js API compatibility and full glTF material support remain future work.

## Verify a change

`cargo tide check` runs formatting, workspace tests, selected doctests and Clippy. `cargo tide smoke` opens native windows and runs the asset, culling and skinning checks. Use the individual commands below for focused work.

```sh
cargo fmt --all -- --check
cargo test --workspace --locked --all-features --all-targets
cargo clippy --workspace --locked --all-features --all-targets -- -D warnings
cargo run --locked --example island -- --smoke
cargo run --locked --example island -- --replay
cargo run --locked --example island -- --reef-smoke
cargo run --locked --features nsh --example offscreen -- coast.png
```

The first three commands need no display. The smoke run opens a window for eight frames and checks the upload size as the boat moves. The replay prints the final boat transform for the [desktop and browser check](tools/web-parity.md). The offscreen run needs a GPU adapter. It compares direct rendering and the NSH path across a resize and a format change, then writes the first frame to a PNG. See [validation and targets](docs/roadmap.md) for coverage.

### Regenerate the fixtures

The island is an original procedural scene authored with [three.js at 9f7518675](https://github.com/mrdoob/three.js/tree/9f75186752b0f456519e854f49f326e368bfa956). To regenerate the island and fish fixtures, run the following from the repository root with Node.js 22.15 or later.

```sh
node tools/export.mjs /path/to/three.js
node tools/reef.mjs
node tools/check-skin.mjs /path/to/three.js
cargo test --locked --test three --test skin -- --nocapture
```

The exporter normalizes object IDs, uses a seeded layout and records the visible meshes' world matrices separately. The test checks transform semantics against those matrices. Shading uses original WGSL and intentionally covers a small material subset.
