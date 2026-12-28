# Static meshlet selection

The [meshlet example](../examples/meshlets.rs) builds spatial triangle clusters, tests them against the camera frustum in one compute dispatch and draws the compacted result with one indexed indirect command. The example uses a depth-only pass to measure geometry work independently of materials. The App renderer has a separate [ordered color path](pipeline.md) enabled with `app.meshlets = true`. Its cluster counts and timings differ from this depth experiment.

## Reproduce

The Reef run uses an embedded GLB in its initial pose. For Intel Sponza, see [geometry preparation and attribution](architecture.md). Run the commands from the repository root on a native adapter with compute and indexed indirect support.

```sh
cargo test --locked --lib -p tide3d-core -p tide3d meshlet
cargo run --release --locked --example meshlets -- --reef
python3 tools/architecture.py
cargo run --release --locked --example meshlets -- --sponza
```

## Using the buffers

Build one [Meshlets](../crates/tide3d-core/src/meshlet.rs) snapshot for a set of static primitives that share a compatible graphics pipeline and material bindings. For a depth pass the vertex buffer can contain just the packed world-space positions from `source.positions()`. For color, supply matching vertex attributes in source order. Keep texture and material batches separate unless the shader resolves them per vertex.

```rust
use tide3d::meshlets::{GpuMeshlets, Meshlets};

let source = Meshlets::build(model.meshes())?;
let gpu = GpuMeshlets::new(device, &source);

// Each frame, before beginning the render pass
if let Some(batch) = &gpu {
    batch.select(queue, encoder, clip);
}

// In a render pass with the graphics pipeline and vertices already bound
if let Some(batch) = &gpu {
    batch.draw(&mut pass);
} else {
    // Use the original direct draw or source.select(clip, &mut indices).
}
```

The builder applies each primitive's affine transform, sorts triangles by Morton code of the centroid and breaks the stream at 64 unique vertices or 126 triangles. It preserves winding, repeated triangles and primitive boundaries. The 32-byte descriptors hold unquantized world bounds and a range in the reordered u32 index buffer. Rebuild after moving or deforming source vertices. For rigid motion of the whole batch, pass `camera.view_projection(aspect) * batch_transform` to both selection and drawing.

[GpuMeshlets](../src/meshlets.rs) returns `None` for an empty stream or a device outside the supported backend and buffer limits. Submit a recorded view before updating another view of the same batch. Each frame uploads 96 bytes of frustum planes and resets the indirect index count. One [64-thread workgroup](../src/meshlets.wgsl) per cluster tests the six support corners against the clip planes. Visible clusters reserve output ranges with one atomic addition each. The GPU copies the corresponding original triplets and the raster pass consumes the count directly. Cluster order may vary. Avoid transparency and order-sensitive equal-depth ties. The host controls submission and optional readback.

## Results on Apple M4 with Metal

The [Sponza report](meshlets-report.json) contains 405 primitives, 2,049,137 vertices and 3,747,018 triangles. Building 60,485 clusters took 384.03 ms after GLB decode. The position buffer occupies 24,589,644 bytes in both paths. The direct index payload is 44,964,216 bytes. The meshlet path uses 91,864,068 bytes for its two index streams, bounds, planes and draw arguments. This adds 46,899,852 bytes before driver overhead. The validation host retains both paths plus readback buffers.

| Camera in the central aisle | Meshlets passing | Indices submitted | Triangles submitted |
| --- | ---: | ---: | ---: |
| Start | 29,386 | 5,473,215 | 1,824,405 |
| Middle | 14,586 | 2,690,679 | 896,893 |
| End | 2,249 | 409,302 | 136,434 |

All six source cameras, the three aisle views and a final view looking away from the scene passed two checks. CPU and GPU emitted the same multiset of ordered triangle triplets. Depth matched bit for bit against the original unpartitioned index stream, including when the indirect count returned to zero. The [Reef check](meshlets-reef.json) also passed three views and the empty view.

| Scene | Direct P50 / P95 ms | Meshlets P50 / P95 ms |
| --- | ---: | ---: |
| Sponza | 7.18 / 10.87 | 5.61 / 8.19 |
| Reef | 2.08 / 5.79 | 2.36 / 7.12 |

These are single runs on a shared machine. Each path encodes one 1280 × 720 single-sample Depth32Float pass per camera. Both paths warm up for four frames and alternate order for 36 measured moving-camera frames. Nearest-rank times include encoding, submission and waiting for completion. Uploading the geometry, validation readback and presentation stay outside timing. The test covers full-detail frustum selection only. It excludes occlusion, cluster LOD, paging, lighting and color. The smaller Reef workload shows the overhead of compaction when little geometry can be rejected.
