# Intel Sponza on the Tide3D renderer

This benchmark measures a single architectural scene with **405 distinct primitive batches**. It complements the [million-instance benchmark](million.md), where many placements share one mesh.

## Prepare and run

Run from the repository root with Python 3, curl and a native GPU supporting compute and indexed indirect draws.

```sh
python3 tools/architecture.py
cargo tide bench architecture
```

The [preparation script](../tools/architecture.py) fetches the first 98,753,377 bytes of the [Intel archive](https://cdrdv2.intel.com/v1/dl/getContent/830833) using HTTP Range. This prefix contains the license and the complete glTF and BIN pair. A pinned SHA-256 digest and the original ZIP checksums detect revision changes or a truncated transfer. The script reuses the local prefix on subsequent runs. It requires a server and proxy that support byte ranges.

All downloaded data and output stay under `target/architecture/`. The repository contains no copy of the model. Keep `credits_license.txt` with local results. The [Rust example](../examples/architecture.rs) produces these files.

| File | Contents |
| --- | --- |
| `result.json` | Adapter, scene size, per-view counts, pixel comparisons, latency percentiles and individual frame samples |
| `view-01.png` through `view-06.png` | The six authored camera positions, orientations and vertical fields of view, rendered with +Y up |
| `view-07.png` through `view-09.png` | Start, midpoint and end of the timed traversal |

## Source and attribution

Frank Meinl and Anton Kaplanyan, *Intel Sample Library*, 2022. The input is the [Intel GPU Research Samples Library](https://www.intel.com/content/www/us/en/developer/topic-technology/graphics-research/samples.html) **Sponza Base Scene**, archive 830833, `main_sponza/NewSponza_Main_glTF_003.gltf` and its matching BIN. Reference photography credits include Katica Putica and Princino.photo, Dubrovnik. No add-on packages are used. The [Khronos sample with Crytek licensing](https://github.com/KhronosGroup/glTF-Sample-Assets/blob/main/Models/Sponza/LICENSE.md) is a separate asset.

Intel lists these sample downloads under Creative Commons Attribution. The archive includes the [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) text and a separate notice on personal, educational and limited commercial use. Review the complete original credits and conditions in `target/architecture/credits_license.txt` before any reuse. The measurements and images here use the geometry-only conversion described below.

## Geometry and rendering

The script preserves the original index, position and normal byte ranges, primitive order, 115 meshes, node hierarchy and transforms. It repacks them as an embedded GLB for `App::load_bytes`. The engine decodes 2,049,137 vertices and 3,747,018 triangles. Opaque flat-color material factors distinguish stone, wood, glass and other surface categories. The renderer uses an ambient light, a sun and one point light.

The test omits the original texture maps, UVs, tangents, vertex colors, transparency, decal blending, authored lighting and shadows. All geometry remains present, including opaque replacements for transparent surfaces. No triangle simplification, light baking or LOD substitution is used. The output is a geometry and visibility test. It cannot establish the performance or appearance of the full textured Intel scene.

Four paths render each 1280 × 720 view with 4× MSAA. Direct drawing submits every primitive. The fused per-batch frustum kernel runs 405 dispatches. [Grouped testing](driven.md#many-single-instance-meshes) runs one. The benchmark also renders each view with Auto and verifies that it selects Grouped, matches every per-batch visibility count and pixel, and creates zero per-batch scan workspaces. The [Hi-Z path](driven.md#current-frame-occlusion) renders a bounded subset into depth, reduces it with ten compute dispatches and tests the grouped commands in one more dispatch. All paths encode 405 color calls. A rejected indirect command has zero instances.

The host compares all four resolved images and Auto from nine views, records actual dispatch counts from the frame graph and reads GPU command counts separately. The two frustum paths must agree on every primitive. Occlusion may only remove primitives. Tests also cover repeated views and switching between the two grouped modes. Camera traversal disables visibility caching, warms up four frames and measures 36 frames per path. A balanced four-order schedule rotates each path through every position equally often. Host time includes encoding, submission and blocking for completion. Model preparation, upload, counter and pixel readback, PNG encoding and presentation stay outside timed frames. P50 and P95 use nearest ranks.

## Automatic path on Apple M4 Metal

Three release runs of the current benchmark each captured nine matching views. Auto selected grouped frustum culling with a single visibility dispatch, 405 color commands and no per-batch workspace allocations. Forced per-batch culling created 405 workspaces on its first render and issued 405 visibility dispatches for each moving view. This changes visibility preparation and leaves the number of encoded color commands unchanged.

| Forced traversal path | P50 ms | P95 ms |
| --- | ---: | ---: |
| Direct | 5.910 | 9.883 |
| Per-batch frustum | 9.270 | 14.913 |
| Grouped frustum | 4.698 | 7.856 |
| Grouped with Hi-Z | 6.174 | 10.020 |

These [recorded timings](complex-architecture.json) pool 108 individual frames per path over three 1280 × 720 runs. Auto is checked for correctness independently of the four forced timing paths. The [four-host suite](complex.md) uses a different resolution, schedule and camera route. Its samples include multiple submissions per queue wait. Compare paths within a single protocol.

## Earlier four-path run on Apple M4 Metal

In the [four-path run](occlusion-report.json) the nine images matched exactly. Across those nine views Hi-Z removed 237 primitive submissions and 755,724 of 16,261,085 color triangles relative to grouped frustum culling. Each fresh view added 64 depth-only calls with 24,438 triangles. Neither path uploaded instance or bounds data during the timed camera traversal.

| Path | P50 ms | P95 ms |
| --- | ---: | ---: |
| Direct | 9.96 | 14.40 |
| Per-batch frustum | 18.28 | 26.09 |
| Grouped frustum | 10.63 | 16.10 |
| Grouped with Hi-Z | 9.98 | 15.04 |

An earlier development pass on the shared machine took 13.90 ms for grouped frustum culling and 15.91 ms for Hi-Z at P50. The relative timing varied with load. Hi-Z remains opt-in. The [meshlet benchmark](meshlets.md) uses a separate single-sample depth path, so its timings cannot be substituted into this table.

## Earlier three-path baseline

In each of three runs the grouped and per-batch paths submitted identical triangle counts. The [recorded final run](architecture-report.json) shows 2,309,408, 1,363,868 and 504,250 triangles at the start, middle and end of the aisle. The three paths had zero different pixels across all nine views.

| Run | Direct P50 / P95 ms | Per-batch P50 / P95 ms | Grouped P50 / P95 ms |
| --- | ---: | ---: | ---: |
| 1 | 9.65 / 18.55 | 24.27 / 34.87 | 10.05 / 18.51 |
| 2 | 10.22 / 13.02 | 19.72 / 26.05 | 8.42 / 13.48 |
| 3 | 9.95 / 15.75 | 17.81 / 30.71 | 8.31 / 21.20 |

These are release builds on a shared machine. The first used the `app` feature, the next two used `models`. Grouping reduced the median relative to per-batch culling in all three runs. Direct draws still won on P95 in the last two runs. These historical measurements used three dispatches per batch (1,215 total) and manual grouping. Current builds use the fused kernel and automatic grouping for this scene on supported devices.

Vertices and indices occupy 110,536,600 bytes of GPU buffer payload. Initial instance and grouped table uploads are 27,540 and 38,880 bytes respectively. Both are zero during the camera traversal. These counts exclude driver allocations, scratch buffers, CPU copies, textures and render targets. They cannot estimate peak VRAM.
