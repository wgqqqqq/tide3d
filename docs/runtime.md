# Runtime and rendering

A simple [animation](../examples/hello.rs) needs only `App::run`. A [controllable cube](../examples/starter.rs) uses `App::run_fixed`. [Expedition](expedition.md) uses `Game` to combine [fixed input and movement](gameplay.md), [components and jobs](ecs.md), cell recycling and [shadows](pipeline.md). Use [Frontier](../examples/frontier.rs) for fixed simulation and tile streaming, or [School](../examples/school.rs) for independently timed actors. All three import `tide3d::prelude::*`. The root crate also exposes `world`, `assets`, `render_graph` and `meshlets`. The `models` feature exposes `gltf` and `crowd`. The `app` feature includes `models`.

[Pearl Passage](atoll.md) combines [paged terrain](terrain.md), [region lifetimes](regions.md), [dynamic actors](actors.md) and [physics and sound](playground.md). Run `cargo tide bench horizon` for the complete replay. `app.fog = Some(Fog::new(0x247fa1, 8., 31.))` fades ordinary geometry, terrain and skinned crowds toward the same sRGB color in linear light, using positive camera-space depth.

## One frame

```text
host time / input
   │
   ├─ GameLoop ── 0..6 fixed steps ── World, movement and triggers
   │              1 update ─────────── camera, streaming and scene edits
   │
   └─ SceneRenderer
        ├─ synchronize changed geometry, transforms and materials
        ├─ choose direct, instanced, grouped or meshlet visibility
        ├─ encode reachable passes on the host encoder
        │    opaque depth → max depth pyramid → indirect commands ─┐
        │    directional depth → filtered shadows ────────────────┤
        │    resident terrain → LOD → compact indices ─────────────┤
        │    independent clocks → joint palettes ──────────────────┤
        │                                                          ▼
        └────────────────────────────── shared depth and color → MSAA resolve
   host submission / presentation / optional diagnostics
```

The host supplies a device, queue, encoder, target, format and physical size. Submit the encoder before recording the next frame with that renderer. Disable command reuse with `set_visibility_cache(false)` if a host can discard a recorded frame. Recreate the renderer on device replacement. An App holds CPU state, which survives replacing a view.

## Simulation and publication

Implement `Game::fixed_update` for deterministic steps and `Game::update` for once-per-frame work. The built-in host uses `app.run_game(game)`. An embedded host keeps `GameLoop::new(game)` and calls `advance(&mut app, time)` once before drawing, regardless of camera count. Simulation runs at 60 Hz with a six-step catch-up bound. Presentation can run at any cadence. The first frame can have zero simulation steps. Use the integer step for replay. Keep asset arrival timing out of deterministic simulation unless explicitly recorded.

[Frontier](../examples/frontier.rs) uses a world entity to move the pilot. A 5 × 5 partition feeds a byte-budgeted `AssetStream`. The example generates up to three tiles per frame and reuses 25 existing instance groups. A 12-second replay at 30 Hz and 120 Hz reaches the same position after 720 steps, with 30 evictions and 6,400 active terrain instances. It reserves 435,200 bytes of tile payload. Scene copies and GPU buffers are separate. The [GLB example](streaming.md) uses a native worker and limits publication to one completion per poll.

## Render graph

[RenderGraph](../src/render_graph.rs) accepts typed pass identifiers and resource keys. Declare one writer per logical resource. Compile from the desired output and any imported resources. Compilation visits only reachable writers, reports missing producers, ambiguous outputs or cycles, and schedules shared dependencies once. A host can use the same planner for its own passes. It does not own command submission, GPU barriers, memory aliasing or a general plugin registry.

The [perspective renderer](../src/driven/graph.rs) reuses compiled schedules. Inspect `renderer.frame_graph()` after drawing. Its path describes ordinary scene draws. Cached commands remove their upstream visibility work. Visible crowds still update when the camera and ordinary scene remain fixed. One color pass uses the same four-sample depth attachment for opaque meshes and animated groups. `renderer.stats()` counts ordinary draws. The graph reports additional depth calls, pyramid dispatches, crowd actors and crowd calls separately.

| Requested behavior | Selection and fallback |
| --- | --- |
| `app.set_render_mode(RenderMode::Auto)` | [Automatic choice](driven.md#automatic-selection) is the default. Use `Direct` or `GpuDriven` for controlled comparisons. |
| `app.gpu_driven = false` | Ordinary objects use direct full-detail drawing. Explicit compute crowds have separate device requirements. |
| `RenderMode::GpuDriven` | Request GPU visibility and LOD. The iOS simulator may use fixed-size masked draws. The renderer draws directly on unsupported devices or if an active batch exceeds the limits. |
| `renderer.set_grouped_culling(true)` | One command-table dispatch with at least 16 active single-instance, single-detail batches. Otherwise normal instancing. |
| `app.occlusion_culling = true` | Requests grouped drawing and a [current-frame depth pyramid](driven.md#current-frame-occlusion). Falls back to grouped, instanced or direct drawing. |
| `app.load_crowd(...)` | Requires storage, compute and an animated GLB. Returns errors on invalid data or, during renderer preparation, insufficient limits. A constrained host can use [CPU sampling](skinning.md). |
| `app.meshlets = true` | [Ordered GPU selection](pipeline.md) for single-instance, single-detail batches. Retains material and texture bindings. Optional Hi-Z. |
| `app.shadows = true` | Single directional map of ordinary opaque batches centered on the camera target. |
| `GpuMeshlets` | Independent [depth experiment](meshlets.md) with spatially sorted triangles. |

## Reproduce

Run `cargo tide bench engine` to exercise ECS, gameplay, [large-world geometry paging](paging.md), the textured meshlet path and Expedition. For Sponza color comparisons see the [pipeline report](pipeline.md).

Run `cargo tide bench runtime` from the repository on a compute-capable GPU. It needs only checked-in models. It checks the fixed-step replay, GLB streaming, meshlet depth, keyed occluder movement and 10,000 animated Reef actors. [The integration check](../examples/model_check.rs) moves a wall across three animated actors and 20 static primitives, checks 12 direct and meshlet Hi-Z image pairs, tests cached visibility during animation and replaces the scene. See [recorded results](runtime-report.json).

For the larger workloads run `python3 tools/architecture.py` once, then `cargo tide bench architecture` and `cargo tide bench meshlets`. The [architectural traversal](architecture.md) uses all original triangles and simplified materials. The meshlet test measures a separate depth pass. Timing numbers from these two tests are not interchangeable.
