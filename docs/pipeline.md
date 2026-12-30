# GPU-driven color and directional shadows

Use the ordinary `App` camera, scene nodes, materials, textures and lights. [Automatic path selection](driven.md#automatic-selection) is on by default. These options are independent and default to off.

```rust
app.meshlets = true;
app.occlusion_culling = true;
app.shadows = true;
```

For an embedded host, inspect `renderer.frame_graph()` after `render`. The selected `path` describes the ordinary color commands. `stages()` reports what ran this frame. A fixed view can reuse commands while lights, shadows and animation continue to update. The host owns encoding boundaries, submission and optional readback.

## Pipeline lifetime

Read these fields from the last nonempty viewport draw. Each creation counts one wgpu pipeline request. Driver cache hits, shader compilation time and GPU execution time are outside these counters.

| Pipeline set | Created by the draw | Resident after the draw |
| --- | --- | --- |
| Main mesh color, refraction capture and shadow casters | `raster_pipeline_creations` | `raster_pipeline_count` |
| Per-batch instance visibility kernels | `instance_pipeline_creations` | `instance_pipeline_count` |

The [raster cache](../src/driven/raster/pipelines.rs) creates a variant on its first draw. It retains the 128 most recently used variants per renderer across target changes. Keys include the draw state, shader specialization, pass, vertex input and applicable attachment format, sample count and origin. Dimensions, material slots and uniform values can change without adding variants. Retiring a shadow map leaves the compatible caster pipeline available. A workload cycling through more than 128 variants can trigger new requests on return.

[Per-batch visibility](../src/driven/compute.rs) creates up to six kernels on first dispatch. Direct and grouped views can skip all six. Grouped visibility, meshlet selection, post-processing and custom shader layers have separate pipelines outside these counts.

Run the cache test and the headless GPU readback checks with an indirect-capable adapter.

```sh
cargo test --locked -p tide3d --lib driven::raster::pipelines
cargo test --locked -p tide3d --test three_shadows --test three_msaa -- --ignored --test-threads=1
cargo test --locked -p tide3d --test dense_stream dense_updates_match_direct_and_rebuild_visible_ids -- --ignored
```

## Geometry

The [selector](../src/driven/clusters.rs) works on a scene whose active ordinary batches each have one instance and one detail level. Large static architecture is a good candidate. Repeated trees and multi-level shapes keep using the existing instanced path. [Animated groups](crowd.md) run separately and share the scene's color and depth attachments. Check for `Meshlets` or `MeshletsHiZ` on the graph. If batch layout, compute, storage or indirect limits rule them out, the renderer can keep ordinary grouped, instanced or direct rendering.

[Ordered clusters](../crates/tide3d-core/src/meshlet.rs) split each local mesh into runs of at most 64 unique vertices and 126 triangles. The source vertex buffers, draw order and material boundaries are preserved. Changing a transform updates the batch table. Changing the ordered geometry keys rebuilds the stream. The standalone [depth experiment](meshlets.md) uses different spatial ordering and different performance characteristics.

Three [compute dispatches](../src/driven/clusters.wgsl) feed the existing graphics pass.

1. Test each parent against the frustum once per workgroup. A parent bounds up to 64 consecutive children within a primitive. Surviving groups test individual leaves against the frustum and optionally the current frame's conservative depth pyramid. Rejected groups clear their previous counts.
2. Compute per-primitive offsets in source order and update the indirect index and instance counts.
3. Copy surviving triangles to disjoint index ranges. The color pass consumes these buffers directly. No normal frame needs a CPU count readback.

This keeps a command per material batch and allocates space for the original and compacted index streams. It reduces submitted geometry when enough of the scene is hidden. For imported geometry it preserves full detail and separate material draws. [Paged terrain](terrain.md) adds its own two-level selection, compaction and indirect draw to the same render graph.

## Lighting

The [shadow pass](../src/driven/raster.rs) renders full-detail ordinary opaque instances from the sun, including potential casters outside the camera frustum. The default single depth map covers a square centered on `app.camera.target` with a half-width of `app.shadow_radius` (default 24 world units). Its side is at most 2,048 texels. The [color shader](../src/driven/shading.wgsl) filters nine depth comparisons, fades at the edges and applies the result to direct sunlight. Ambient, emission, unlit materials and local lights remain independent.

The pass is skipped with shadows disabled or a dark sun. The renderer reuses the depth texture while the size and layer count match, then releases it when the shadow pass becomes inactive. Enabling it adds geometry work every frame, recorded in `shadow_draws`. Set `app.shadow_cascades` to 2 or 3 for [nested coverage, HDR and lighting options](modern.md). Transparent casters and animated crowd shadows remain outside this pass. In [Expedition](expedition.md) the robot is composed of ordinary scene nodes.

## Reproduce

```sh
cargo tide bench engine
python3 tools/architecture.py
cargo tide bench pipeline
```

The first command uses bundled examples, including textured fish with a moving wall, independent GPU animation and a shadowed character replay. Only the last command needs the prepared [Sponza geometry](architecture.md). It captures full-detail RGBA8 at 1280 × 720 with four samples and compares the two cluster paths to direct draws. On Apple M4 Metal, all nine views matched exactly in both modes. An unchanged view reused commands with the same pixels and counts.

| Sponza workload | Result |
| --- | ---: |
| Original triangles per view | 3,747,018 |
| Parent bounds | 1,222 |\n| Ordered clusters | 59,099 |
| Color calls per view | 405 |
| Frustum, summed over nine views | 12,177,692 triangles |
| Frustum and Hi-Z, summed over nine views | 8,921,796 triangles |
| Extra Hi-Z depth prepass per rebuilt view | 64 calls, 24,438 triangles |
| Pyramid reductions per rebuilt view | 10 dispatches |

The [GPU counter report](pipeline-report.json) measures 26.7% fewer submitted color triangles with Hi-Z than with cluster frustum selection alone. The comparison uses simplified opaque materials with shadows disabled. The prepass, pyramid and index compaction cost time. This check makes no frame-rate claim.
