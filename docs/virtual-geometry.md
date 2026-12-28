# Virtual geometry

Enable `models`. One call after loading opts every placement of that cached asset into two levels of geometric detail.

```rust
let reef = app.load_bytes("reef", include_bytes!("data/reef.glb"))?;
app.virtualize(reef)?;
```

The same API works for programmatically constructed indexed triangle lists. `add_mesh` and `load_bytes` share keys. A repeated key places another copy of the first model and shares the same geometry, textures and material IDs.

```rust
let orb = app.add_mesh("orb", Geometry::Sphere.mesh())?;
app.virtualize(orb)?;
app.object(orb).set_position(2., 1., 0.);
```

## Optional controls

```rust
use tide3d::virtual_geometry::GeometryBudget;

app.geometry_budget(GeometryBudget {
    resident_bytes: 32 << 20,
    upload_bytes: 256 << 10,
    refine_pixels: 96.,
})?;
app.meshlets = true;
```

The defaults are 64 MiB of fine vertex and index buffers per view, 2 MiB of fine writes per rendered frame, and 128 physical pixels. Set `resident_bytes` to zero to test coarse rendering. `upload_bytes` must be positive and divisible by four.

Read `view.geometry_stats()` after rendering. `resident_bytes` includes full allocations for incomplete transfers. `staged_bytes` counts the payload already written into those incomplete pages. `deferred` counts requests excluded by residency or device limits. `requested - fine` also includes pages waiting on the transfer limit. Triangle counters count one copy of each primitive before visibility and instancing.

## Frame behavior

1. During `virtualize`, the CPU contracts short interior edges on indexed primitives. It locks boundaries and split seams, checks neighboring triangle orientation and keeps original vertex attributes. The target is about one third of the original triangles. Small or unsuitable primitives retain their original geometry.
2. At first use, each view pins one coarse batch per primitive. Every visible placement contributes its transformed full bounds. The largest projected footprint across placements sets the priority of their shared fine page. Frustum rejection suppresses offscreen requests. An existing request persists down to 75% of the threshold.
3. The CPU chooses pages in descending projected size with stable tie breaking. Oversized pages stay coarse. A full fine allocation can take many frames to upload. A camera move or a lower budget can discard a partial transfer or evict a completed page.
4. Only a complete transfer changes the active vertex and index buffers. The material binding, placement data and primitive draw position survive each swap. The renderer updates indirect counts and invalidates cached visibility before drawing. Eligible scenes can use GPU meshlet culling, and ordinary indirect or direct paths can consume the same pages.
5. Independent views own their resident sets. Replacing the scene releases the old geometry on the next render. Reusing an asset key retains the CPU model and its prepared hierarchy.

## Reproduce the check

```sh
cargo run --release --locked --features models --example virtual_geometry
```

The [recorded run](virtual-geometry-report.json) reads RGBA8 frames for `reef.glb` at 768 × 448. It starts with an ordinary full-detail reference, enables streaming on the already rendered asset, cancels a partial transfer by moving the camera, and returns to the near view. Five fine pages take 27 frames at 16 KiB per frame. The ready image matches the direct reference pixel for pixel. A second view starts coarse. Evicting the first view’s fine pages restores its original coarse image. The example also checks the path with meshlets disabled and clears the scene.

## Current scope

Each static model primitive is a single refinement unit. A large primitive must fit the fine allocation budget to refine, even if only a small region is visible. Decoded source geometry and coarse proxies stay in CPU memory. Simplification runs synchronously during loading. Texture data, pinned geometry, visibility scratch buffers and meshlet stream rebuilds have separate costs outside the fine budget. The implementation does not page files from disk, handle animated skin deformation or provide continuous geometric error bounds. The next step for large assets is an offline spatial hierarchy with independently addressable submeshes.
