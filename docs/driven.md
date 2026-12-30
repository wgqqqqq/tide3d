# GPU-driven perspective instancing

[App](../src/app.rs) groups visible scene objects by shape and feeds the [indexed renderer](../src/driven.rs). Camera changes need one 96-byte uniform write. The renderer keeps each mesh and its source instances on the device. The host can rotate the camera without visiting the objects again or reading visibility results.

## Start with a scene

The application API chooses a submission path for the current scene. With the `app` feature, call `show()` for a static scene or `run` with an update callback. Hosts that already have an event loop can give the same app to `SceneRenderer::render` and submit their own frame.

```rust
use tide3d::prelude::*;

fn main() -> AppResult {
    let mut app = App::new();
    app.camera = PerspectiveCamera::new(45., 0.1, 500.).at(0., 1., 6.);
    app.lod_pixels = 28.;
    app.add(Object::sphere(0xff8538));
    app.show()
}
```

## Automatic selection

Ordinary scenes need no switches. `App::new()` defaults to `RenderMode::Auto`. Each view selects a path after synchronizing models and geometry pages. The renderer caches active batch sizes, detail levels, storage eligibility and full-detail triangle counts. A batch resize, geometry replacement or page swap invalidates this estimate. Camera motion, transform edits and color changes reuse it. Selection requires no frame timing or GPU readback.

| Request | Behavior |
| --- | --- |
| `app.set_render_mode(RenderMode::Auto)` | Return to automatic selection. |
| `app.set_render_mode(RenderMode::Direct)` | Draw every ordinary instance at full detail. |
| `app.set_render_mode(RenderMode::GpuDriven)` | Request GPU visibility even for a small batch. Device limits and fallbacks still apply. |

`app.render_mode()` returns the request. After rendering, `renderer.frame_graph().path` shows the executed path. The legacy `app.gpu_driven = false` switch still disables GPU visibility. Restoring it to `true` restores Auto or a previous explicit GPU request. The low-level `DrivenRenderer` keeps its explicit policy. Standalone crowd and skinning workloads retain their existing capability requirements.

On devices supporting indirect draws, the [selector](../src/app/adaptive.rs) checks the following paths in order.

| Path | Entry conditions |
| --- | --- |
| Grouped | At least 128 active batches, each with exactly one instance and one detail mesh. The shared table and dispatch must fit device limits. Total triangles must reach 1,048,576 on desktop and Web or 2,097,152 on native mobile. |
| Per-batch | At least `max(8192, 512 × batches)` instances or `max(1048576, 65536 × batches)` full-detail triangles. Native mobile multiplies this triangle threshold by four. |
| Direct | Smaller workloads, disabled GPU visibility or an active batch exceeding compute storage limits. |

These thresholds are initial estimates pending physical-device calibration. The current automatic path keeps a 25% lower exit threshold. Losing eligibility takes effect immediately. Switching scenes or overriding the policy clears the previous automatic state. Explicit grouped culling, Hi-Z, meshlets, hierarchical scans and terrain keep their existing capability checks.

For a full-detail culling comparison, request `RenderMode::GpuDriven` and set `app.lod_pixels = 0.`. A positive threshold permits lower-detail geometry for small objects. The default threshold is 28 physical pixels. The GPU uses a conservative projected size, so the cutoff can change with orientation, distance from the center of the view, and device pixel ratio.

## Embed only the indexed renderer

```rust
use tide3d::{Geometry, GeometryCache, Instance, Mat4, driven::DrivenRenderer};

let mut renderer = DrivenRenderer::new(device);
renderer.set_background(0x10223b);
let key = Geometry::Sphere;
let mut cache = GeometryCache::new();
let (high, low) = cache.get(key);
renderer.upload(device, queue, key, high, low)?;
let instances = [Instance {
    matrix: Mat4::IDENTITY.to_cols_array(),
    color: [255, 133, 56, 255],
}];
let uploaded_bytes = renderer.sync(device, queue, key, &instances)?;

// For each frame, supply a perspective camera and a host-owned Frame.
renderer.draw(frame, &camera);
```

- Upload geometry once per key. The renderer takes vertex positions, normals, UVs and triangle indices from each mesh. Both levels use `high.material.texture`. The instance supplies a column-major affine transform, three sRGB bytes and a [material index](lighting.md). When calling `upload` directly, incorporate the mesh transform in each instance and pass material factors via `set_lighting`. The [GLB integration](models.md) handles both steps automatically. Use finite transforms and normals. The [shading pass](../src/driven/shading.wgsl) uses two-sided studio lighting, inverse-transpose normals, depth testing and 4× MSAA.
- A successful replacement of a geometry key empties its old instance list. Invalid geometry leaves the old batch untouched. Call `sync` with the replacement instances before drawing.
- Call `sync` only for edited batches. It compares against a CPU snapshot and issues at most eight writes per batch. It skips unchanged ends and up to seven of the largest unchanged gaps of eight or more records. Smaller gaps are folded into nearby writes. Replacing the entire batch requires one write. Growth can reallocate a batch and upload its full contents. An empty slice hides the batch and retains its capacity.
- Render every geometry batch into a single shared color and depth pass. The host supplies a single-sampled, renderable target with 4× MSAA resolve support. Submit before recording another frame with the same renderer. Use a separate renderer per device and concurrent view.

## Supply a stream from Rust

For a host using `BatchRenderer`, generate transforms directly into the renderer's source layout with [`TransformProgram`](../crates/tide3d-core/src/transform_program.rs). No scene graph or JS runtime is required. The program is a validated sequence of scalar operations on immutable input rows and absolute time. Use it when a formula fits the available operations. A simulation can also fill a `Vec<Instance>` itself.

```rust
use tide3d::{TransformOp::*, TransformProgram};

// Two instances. Column 0 is the starting X coordinate.
let mut poses = TransformProgram::new(
    vec![Constant(1.), Constant(0.), Input(0), Time, Add(2, 3)],
    [0, 1, 1, 4, 1, 0, 1, 1, 1, 1, 0, 1],
    2, vec![0., 3.],
)?;
let mut scratch = Vec::new();
// For each time sample, with a previously uploaded batch and a valid material slot:
poses.write_instances(&mut scratch, time, [255, 255, 255, slot], None)?;
let stats = renderer.sync_owned(device, queue, id, &mut scratch)?;
```

The twelve output indices name the first three rows of an affine matrix. Each instance rounds once to f32 before applying an optional parent. `sync_owned` compares values with the resident snapshot, uploads changed spans and exchanges CPU vectors. On success the producer receives the previous storage and must refill it before its next submission. An empty vector hides the batch while preserving the GPU capacity. Use `SyncStats.bytes`, `writes` and `allocations` to count payload bytes, queue writes and allocations of the primary instance buffer. These counters exclude uniforms, temporary visibility storage and private driver allocations.

## GPU data flow

`SceneRenderer` can reuse the previous indirect commands and ID streams. A new clip transform, target size or LOD threshold invalidates the lists. An edit to a transform or a change in the active instance layout invalidates the affected batch. A journaled color edit or a light or material edit leaves visibility intact. `classified_batches()` counts the batches actually reclassified. The low-level renderer defaults to fresh classification. Toggle reuse with `set_visibility_cache`. Submit each successful recording before drawing another view. Disable this optimization if the host can discard recorded commands.

`sync_stats()` distinguishes full-batch input (`scanned`) from distinct journaled slots (`sparse`) and actual transfer bytes (`bytes`). The journal is bounded. A reader that falls behind or encounters a layout change performs a full diff. Journaled updates coalesce small gaps directly and bypass the full-input eight-write planner. Multiple views consume the same changes independently.

The [visibility kernel](../src/driven/visibility.wgsl) fuses classification, prefix scan and scatter into one 64-lane workgroup for batches of up to 512 instances. Each lane owns a consecutive range of up to eight instances. Lane order and low-to-high bit iteration preserve the two detail streams. Bigger batches use the three dispatches below. Above 32,768 instances the optional [hierarchical scan](million.md) adds a fourth dispatch. Draw commands always use first instance zero.

1. **Classify.** A group of 64 threads tests 64 transformed boxes. The local bounding box covers both detail meshes. For each clip plane, the shader projects the center and three half axes, then adds the absolute contributions along that plane. This handles rotated, skewed and unevenly scaled shapes. Conservative intersections can keep some invisible geometry. There is no occlusion test.
2. **Scan.** Each group emits two 64-bit visibility masks. A 64-lane workgroup scans consecutive ranges of masks and computes exclusive prefixes for both detail levels. For large batches each segment covers 256 blocks. Its total and prefix reuse padding in the block storage. A second scan combines the segment totals. The final scan writes two 20-byte indexed draw commands. A fully rejected batch receives zero instance counts.
3. **Scatter.** Each surviving lane computes its rank within its mask using population counts and writes just one 32-bit source index. Each detail stream retains its original source order. The vertex shader fetches the matrix and color by that index from the resident buffer.

For the detail test, let `p` be the clip-space center and `r` the componentwise sum of absolute clip-space half axes. When `p.w <= r.w`, the box may cross the eye plane, so it stays at full detail. Otherwise the shader bounds the screen extent per axis using `viewport * (r.xy + abs(p.xy / p.w) * r.w) / (p.w - r.w)`. It selects the lower-detail mesh only if both bounds fall below the threshold. This approximation can choose extra detail for off-axis geometry.

The renderer emits up to two indirect draws per active batch. Identical high and low geometry, including the built-in box and plane, uses one vertex/index pair and one draw with all visible instances in the high stream. When using distinct levels, high detail draws before low detail. Avoid relying on draw order for coplanar surfaces split across levels or batches.

The GPU keeps a 68-byte source record for each allocated instance. The first per-batch classification allocates two 4-byte output IDs per instance, 32 bytes per 64-record block, 48 bytes of parameters and 40 bytes of draw arguments per batch. Direct and grouped draws can skip these allocations entirely. Switching paths retains existing workspaces for reuse until a batch grows or is replaced. The CPU keeps a snapshot for incremental synchronization. This renderer is separate from the [orthographic box and shadow path](culling.md). Skinned meshes use the [animated mesh pipeline](skinning.md).

## Limits and counters

The renderer checks compute workgroups, storage bindings, dispatch dimensions and buffer limits. Browser WebGPU, macOS Metal, Vulkan and DX12 are eligible. On iOS use `required_features: tide3d::driven::optional_features(&adapter)` in the device descriptor. The bundled host already does this. For iOS Metal, [capability checks](../src/driven/capabilities.rs) require compute, vertex storage, indirect execution and the corresponding Metal indirect feature exposed by wgpu 30. Other devices can fall back to full-detail direct draws. If an active batch fits a vertex buffer but exceeds compute limits, the whole view draws directly. Shrinking or hiding that batch permits GPU mode again. Exceeding the vertex buffer limit returns a `sync` error.

On the iPhone 16 simulator used here, Metal exposes compute and vertex storage without indirect execution. Auto draws directly. With the simulator's optional storage feature an explicit GPU request runs the same visibility pass, then [masks unused IDs](../src/driven/masked.wgsl) and issues fixed-count draws. `RenderPath::Masked` still invokes vertex shaders for the hidden tail. It cannot measure the throughput of a physical iPhone's indirect draws. The mask path is limited to ordinary instances and excludes grouped culling, terrain and meshlet indirect submission.

`gpu_driven()` reports GPU visibility, including masked visibility. `stats()` reports source instances, nonempty geometry batches and encoded draw calls, including zero-instance indirect calls. Inspect `renderer.frame_graph()` after rendering.

| Counter | Meaning |
| --- | --- |
| `visibility_dispatches()` | Actual per-batch, grouped and meshlet dispatches combined. A cached view reports zero. Depth-pyramid construction, terrain and animation are separate. |
| `instance_dispatches` | Per-batch scans including any mask passes. |
| `grouped_dispatches` | One shared visibility dispatch for uncached grouped or Hi-Z views. |
| `instance_allocations` | Number of new per-batch workspaces allocated this frame. |

For optional per-level diagnostics, call `copy_draw_counts` on the same encoder after a nonzero-sized GPU draw. Provide a buffer with `COPY_DST | MAP_READ` usage and at least `stats().batches * 8` bytes. Submit and map asynchronously. Each nonempty batch contributes two little-endian u32s in upload order, high then low. Direct mode, missing copy usage or an undersized destination returns false. A delayed reader should associate each sample with the batch layout at the time of encoding.

## Check correctness and timing

```sh
cargo run --release --locked --example driven_check
cargo run --release --locked --example driven_check -- --direct-only
```

The [offscreen check](../examples/driven_check.rs) verifies empty views, two geometry batches, objects behind the eye and beyond the far plane, a partially visible edge object, a one-record edit, clearing a batch, capacity growth, camera motion and mode switches. On direct-only hardware or with `--direct-only`, the check verifies the background, two direct draws and non-background pixels before exiting. On GPU-driven hardware, a permuted 256 × 256 grid plus one equal-depth duplicate exercises stable compaction across 1,025 groups. Moving just the first and last records out of view must transfer 136 bytes and reduce visibility by two. Restoring them must reproduce the original image. The camera starts with 1,162 candidates, moves to 513 and then rejects the whole batch. At full detail the check requires exact pixel agreement with direct rendering. At reduced detail it expects a change in the image.

The benchmark rotates the order of three paths on a 512 × 320 RGBA8 target. Each path warms up three frames and times sixteen. One measurement includes encoding, submission and a host wait for completion. Pipeline construction, geometry upload, instance synchronization, pixel readback and presentation are outside the measurement. These serialized host times measure one synthetic view with many offscreen objects. Record hardware and visible fraction when comparing different scenes.

### Sample run on Apple M4 with Metal

A release run of this check on a shared development machine produced these measurements. The 65,537 source records required 4,456,516 bytes on initial upload. During camera movement the example submitted only the camera uniform. The full-detail result matched direct rendering pixel for pixel, including an extra test with a rotated, nonuniformly scaled sphere.

| Mode | High instances | Low instances | P50 ms | P95 ms |
| --- | ---: | ---: | ---: | ---: |
| Direct | 65,537 | 0 | 10.108 | 14.230 |
| GPU culling | 1,162 | 0 | 4.251 | 7.102 |
| GPU culling and LOD | 432 | 730 | 3.742 | 8.674 |

The lower-detail cylinder has 32 triangles, down from 192. The mixed view changed 82,273 pixels relative to full detail. Most of the measured savings came from rejecting offscreen geometry. The extra detail level had a higher P95 in this run. An earlier run on this machine measured 3.707 ms P50 at full detail and 4.326 ms with LOD. LOD can cost more than it saves in this view. Test a representative camera path before selecting a threshold.

## Many single-instance meshes

[Intel Sponza](architecture.md) enters this path automatically on eligible devices. To compare it with independent GPU scans, use `app.set_render_mode(RenderMode::GpuDriven)` with Hi-Z and meshlets disabled. Set `renderer.set_grouped_culling(false)` for independent scans and `true` to request grouping. In Auto, false releases this explicit request. The low-level `DrivenRenderer` still defaults to independent scans.

Manual grouping requires at least 16 active batches with one instance and one detail mesh each. If the layout, buffer or workgroup limits fail, the renderer uses ordinary per-batch visibility when supported. Check `grouped_culling_active()` after drawing.

The GPU reads a persistent table of transforms, bounds and index counts. A single compute dispatch writes one 20-byte indexed indirect command per batch. The renderer binds each mesh and issues its own draw in upload order. Each command draws zero or one instance starting at zero, so the vertex shader reads attributes straight from the resident source buffer. An edit updates the contiguous range from first to last differing table row. `grouped_upload_bytes()` measures those writes separately from the regular instance stream. Camera motion invalidates visibility and leaves the table intact. Grouped and per-batch commands have independent visibility caches.

## Current-frame occlusion

Set `app.occlusion_culling = true` to request Hi-Z. The low-level equivalent is `DrivenRenderer::set_occlusion_culling(true)`. This implies grouped selection. Unsupported layouts or limits fall back to existing paths. [Frame diagnostics](runtime.md) distinguish a cache hit from disabled occlusion.

The depth stage ranks opaque meshes by transformed box surface area divided by the square root of triangle count. It selects at most 64 meshes and 65,536 triangles, excluding individual meshes above 8,192 triangles. Only real source triangles write depth. The selector runs on geometry and transform changes. It can miss good occluders, which reduces savings.

The prepass writes the current camera's four-sample depth. Each base tile stores the farthest sample of a 2 × 2 pixel block, including the clear depth of 1. Each subsequent mip takes the maximum and folds odd tails into the last parent. The visibility shader projects all eight box corners, skips boxes crossing the near or eye plane, expands the rectangle by one pixel and checks every intersecting tile at the chosen mip. Only strictly farther boxes with a depth margin are rejected. The color pass clears depth again. Only ordinary opaque, single-detail batches take part in the occluder table. Animated groups share the color pass and depth test.

The [Sponza traversal](architecture.md) records depth-only work separately. A result with fewer color triangles can still cost more due to attachments, dispatches and depth calls. Profile on each device.
