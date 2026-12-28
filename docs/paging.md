# Large-world coordinates and GPU geometry pages

[Paging](../examples/paging.rs) connects the existing [CPU stream](streaming.md) to one persistent GPU buffer. The host supplies cell-local vertex or index data, including the coarse representation. The same CPU planner supports native workers and host-driven browser fetches.

## Follow the player

Keep the authoritative camera and actor positions in double precision. Choose a cell size, an outer radius and an inner detail radius in cells.

```rust
use tide3d::paging::{Detail, FloatingOrigin, PageBudget, PageKey, PagePool};
use tide3d::assets::AssetStream;

let mut view = FloatingOrigin::new(16., 2, 1)?;
let mut cpu = AssetStream::<Vec<u8>, PageKey>::new(4 << 20, Vec::len);
let mut gpu = PagePool::new(device, PageBudget {
    gpu_bytes: 8 << 20,
    page_bytes: 128 << 10,
    upload_bytes: 64 << 10,
})?;
```

Update the view on the first frame and each time the eye moves. Call `plan` once initially, even for a camera starting in cell (0, 0), then each time the center cell changes. Pass a stable upper bound per CPU payload.

```rust
view.update(eye_f64)?;
app.camera.eye = view.local(eye_f64);
app.camera.target = view.local(target_f64);

cpu.plan(view.pages().iter().map(|&key| {
    let bytes = match key.detail {
        Detail::Coarse => 16 << 10,
        Detail::Fine => 128 << 10,
    };
    (key, bytes)
}))?;
```

The [origin](../src/paging.rs) floors all three camera coordinates on a grid, including negative positions. It uses the nearest-first offsets of `WorldPartition` and keeps absolute XZ cell identities in signed 32-bit integers. A radius of 2 requests 25 coarse pages. An inner radius of 1 adds 9 fine pages. Coverage takes priority over refinement. Each radius includes diagonals. Invalid or overflowing neighborhoods fail without changing the previous view.

For each object, convert its absolute position with `view.local`, subtracting the origin before conversion to f32. To move existing local simulation state across an origin shift, save its previous `view.absolute(local)` and convert it back with the updated view. Recompute the camera target and transforms in the same coordinate system. A cell mesh stays in local coordinates. Set its translation to `view.cell_origin(cell)`, the cell's lower XZ corner on the global ground plane. Moving the origin leaves the mesh bytes intact.

## Publish and draw

For host-managed loading, take jobs from `cpu.next_job()` and complete them with `job.complete(Ok(bytes))`. A late ticket loses its authority if the cell is evicted or the stream requests a newer revision. Native hosts can instead construct `AssetStream::background` and call `pump`. Keep CPU publication and GPU transfer budgets separate.

Call `gpu.upload(queue, &view, &cpu)` once per frame after CPU publication. For each cell in `view.cells()`, `gpu.page(cell)` returns an optional `(Detail, wgpu::BufferSlice)`. Use the slice directly in `pass.set_vertex_buffer` or `pass.set_index_buffer` with your own layout and pipeline. Fetch slices anew each frame and submit draws before calling the next upload. The [sample](../examples/paging.rs) includes a full pass and readback.

The [pool](../src/paging/pool.rs) rounds the total GPU budget down to whole slots. One slot is reserved for staging. A payload must fit a page, be nonempty and use a multiple of four bytes. Invalid replacements retain the last complete page. A partial write uses several frames if necessary. When it finishes, the staged slot becomes drawable and the previous or a free slot becomes the next spare. A new higher-priority upload or changed source revision can preempt a partial write. The GPU table tracks revisions with weak identities, so it cannot keep a retired CPU payload alive.

Only keys within the GPU slot capacity are admitted, in demand order. If the complete coarse window exceeds capacity, some cells remain absent. A nearby cell uses coarse geometry until fine geometry is complete. A cell leaving the fine ring keeps its coarse page. Old complete GPU data can remain visible within the admitted region while a CPU source is missing or being replaced. Releasing the pool releases its allocation. Create a fresh pool after device replacement.

## Measured behavior

Run `cargo run --release --locked --example paging` on a native GPU. The [Apple M4 Metal run](paging-report.json) checked all 589,824 pixels across 16 offscreen frames at 192 × 192. Diagnostic colors encode the cell and detail level. Every frame matched, including empty regions.

| Scenario | Observed result |
| --- | --- |
| Absolute X at 1,000,000,000.125 | Local X retained 0.125 in a 16-unit cell. |
| 3 × 3 window, inner radius 0 | Three new coarse cells per frame, all nine after three frames. |
| 288-byte fine tile, 216-byte transfer cap | Drew the existing coarse tile after 216 bytes, then switched after the final 72 bytes. |
| Stationary camera | Zero payload writes. |
| Move east one cell | Six coarse pages reused, three added and the former fine page demoted. |
| Teleport during replacement, then return | Discarded the partial write, evicted the ten old pages, rejected a delayed CPU ticket and recovered full coverage. |

The example reserves 936 bytes of CPU payload and allocates 3,168 bytes of GPU buffer storage, including the spare. These deliberately small budgets force multi-frame publication. They exclude decoder scratch, driver and queue staging allocations, render targets and readback. This test checks a two-level geometry pool. Cross-cell seam handling, texture streaming, automatic LOD generation and full-scene timing remain separate work.
