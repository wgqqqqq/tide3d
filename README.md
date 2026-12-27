# Tide3D

A small, embeddable Rust 3D engine. Build a scene with groups and meshes, then render it into your own GPU target. The host controls the window, input, scheduling and presentation.

[中文快速开始](docs/zh-CN.md) · [Roadmap](docs/roadmap.md) · [Scene graph](crates/tide3d-core/src/lib.rs) · [Renderer](src/render.rs)

![Lighthouse Island rendered with Tide3D on Metal](docs/island.png)

## Sail to the pier

Use a recent stable Rust toolchain. The desktop example needs a display and a wgpu-compatible GPU. Its scene ships with the repository, so you can run it without Node.js or a three.js checkout.

```sh
cargo run --locked --example island
```

Steer the sailboat to the wooden pier. **WASD** or the arrow keys move relative to the camera. Drag with the left mouse button to orbit, scroll to zoom, press **R** to reset and **Esc** to exit. The title changes when you dock.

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

- **tide3d-core** holds the append-only graph, local transforms, inherited visibility and a narrow three.js JSON importer. It has no GPU or window dependencies. A cached instance slice is the boundary between simulation and rendering.
- **tide3d** re-exports the core and wgpu. Call `Renderer::sync` after editing the scene, then `Renderer::draw` with a camera and a host-owned `Frame`. The host submits once per view update. The renderer reuses GPU buffers and writes the span between the first and last changed instances.
- **nsh** is optional. Its [GpuRenderer adapter](src/nsh.rs) accepts a static, shareable snapshot and records commands on the host's encoder. The offscreen example exercises the adapter without launching a Native Shell app.

The first renderer draws opaque unit boxes with per-instance color, an orthographic camera, directional shadows and 4× MSAA. It expects an RGBA8Unorm or BGRA8Unorm target. Use positive scales without shear. The scene importer reads one shared unit BoxGeometry, Scene, Group, Mesh, visibility, matrices and the base color of opaque MeshStandardMaterial objects. General three.js API compatibility, glTF and full PBR are future work.

## Verify a change

```sh
cargo fmt --all -- --check
cargo test --workspace --locked --all-features --all-targets
cargo clippy --workspace --locked --all-features --all-targets -- -D warnings
cargo run --locked --example island -- --smoke
cargo run --locked --features nsh --example offscreen -- coast.png
```

The first three commands need no display. The smoke run opens a window for eight frames and checks the upload size as the boat moves. The offscreen run needs a GPU adapter. It compares direct rendering and the NSH path across a resize and a format change, then writes the first frame to a PNG. See [validation and targets](docs/roadmap.md) for coverage.

### Regenerate the fixtures

The island is an original procedural scene authored with [three.js at 9f7518675](https://github.com/mrdoob/three.js/tree/9f75186752b0f456519e854f49f326e368bfa956). To regenerate both checked-in fixtures, run the following from the repository root with Node.js 22.

```sh
node tools/export.mjs /path/to/three.js
cargo test --locked --test three -- --nocapture
```

The exporter normalizes object IDs, uses a seeded layout and records the visible meshes' world matrices separately. The test checks transform semantics against those matrices. Shading uses original WGSL and intentionally covers a small material subset.
