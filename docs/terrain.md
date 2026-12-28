# Paged terrain and GPU detail selection

Give a moving [region window](regions.md) a color and a pure height function. It generates both detail levels from absolute XZ coordinates. Keep the authoritative player coordinates in f64 and convert camera positions to the local frame after updating the regions.

```rust
use tide3d::prelude::*;

let mut app = App::new();
let mut regions = Regions::new(8., 4, 2)?
    .with_terrain(0x80b960, |x, z| (x * 0.1).sin() as f32 + (z * 0.2).cos() as f32);
let eye = [1_000_000_002., 4., 1_000_000_004.];
regions.update(&mut app, eye)?;
app.camera.eye = regions.view().local(eye);
app.camera.target = app.camera.eye + Vec3::new(0., -1., -3.);
```

For a stationary patch, use `app.terrain = Some(Terrain::new(8., height)?)`. For a custom window call `terrain.follow(&view)`. The managed variant follows the view automatically and detaches its own terrain on `regions.clear(&mut app)`. The next render without that terrain releases its per-renderer resources. One app has one terrain layer. Ordinary scene nodes, lights, shadows and fog remain available.

## From a cell to a draw

1. [Terrain](../src/terrain.rs) samples 6 × 6 coarse quads and 24 × 24 fine quads. Coordinates use a common integer lattice before f64 scaling. Normals use the same sampling distance. The fine boundary collapses intermediate vertices to coarse endpoints. The index template deliberately includes degenerate triangles. Unit tests check orientation, edge alignment, area and continuity across a negative billion-unit boundary.
2. [PagePool](paging.md) keeps one spare slot for in-progress uploads. Coarse coverage has priority over refinement. An incomplete fine page cannot replace its coarse root. A cold cell is absent until its first coarse page completes. A renderer owns a CPU stream and a GPU buffer for this window. Binary pages from `Regions::with_pages` use a separate user-managed pool.
3. A [compute dispatch](../src/driven/terrain.wgsl) tests each complete root and estimates its projected diameter. Inside the fine neighborhood, a large enough resident root can expand to 36 meshlets of 4 × 4 quads. Child tests reject invisible parts. Workgroups compact indices using GPU counters. Each index encodes its vertex slot, so one indexed indirect call can consume geometry from different cells without a CPU count readback.
4. The [render graph](runtime.md) combines terrain, ordinary opaque geometry and animated actors in the color pass. GPU eligibility follows the existing renderer checks. A direct fallback and the optional shadow pass draw the best complete detail per cell. Imported [static meshlets](pipeline.md) have a separate parent hierarchy and retain the original material batches.

The default transfer budget is 256 KiB per rendered frame. Set `terrain.upload_bytes` to a positive multiple of four. Changing the allocation settings rebuilds the pool. The limit covers page payloads, excluding transforms, uniforms, index templates, generated CPU vertices and driver overhead. Terrain generation is synchronous. A complete, stationary window skips generation and residency scans. The GPU still evaluates the view. Set `terrain.lod_pixels` to zero to request the finest available geometry. Higher thresholds favor coarse roots. The default threshold is 160 physical pixels.

## Verify

Run `cargo tide bench terrain`. The [Metal replay](terrain-report.json) covers 76 frames at 768 × 448. A 25-cell window reserves nine extra fine slots and one spare, consuming 700,000 GPU buffer bytes. The 12,288-byte upload cap forces multi-frame transfers. Four settled views, including a teleport and return, matched direct pixels at maximum available detail. Color calls fell from 25 to one. The optional sun pass has its own draw count.

| Threshold in pixels | Visible roots | Fine roots | Fine meshlets | Submitted triangles |
| ---: | ---: | ---: | ---: | ---: |
| 0 | 14 | 6 | 173 | 6,112 |
| 450 | 14 | 5 | 137 | 5,032 |
| 700 | 14 | 3 | 65 | 2,872 |
| 100,000 | 14 | 0 | 0 | 1,008 |

These are geometry counts at a fixed camera. Lower detail changes the surface. Use `frame_graph().terrain` for CPU submission statistics. The optional `copy_terrain_counts` diagnostic copies five indirect words plus visible root, refined root and visible fine meshlet counts. This implementation targets continuous height fields. Arbitrary mesh simplification, virtual textures and automatic collision meshes remain separate work.
