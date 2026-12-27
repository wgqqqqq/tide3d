# Compute skinning

The desktop and WebGPU reef hosts call [`Reef::with_gpu`](../examples/common/reef.rs). The constructor uses CPU deformation for rigid assets or when device limits cannot accommodate the compute pass. `reef.gpu_skinning()` reports the active mode. `Reef::new` preserves the CPU baseline for the offscreen parity test and frame benchmark.

## Integrating a model

1. Decode the GLB with `tide3d_gltf::Model::from_glb`. The loader evaluates the first pose on the CPU, including validation and initial vertex deformation.
2. Use `model.skin_binding(mesh)` to find the joint palette index and validated rest vertices for each skinned primitive. Convert these once to `mesh::SkinBinding` with `mesh::SkinVertex` values. Rigid primitives have no binding. Call `MeshRenderer::upload_skinned` with all meshes and the skin bindings.
3. For each GPU frame, call `model.sample_pose(seconds)`, then `renderer.update_skinned(queue, encoder, model.meshes(), |i| model.palette(i))` and `renderer.draw` on the same encoder. The host submits that encoder before preparing another pose. The CPU fallback calls `model.sample`, `renderer.update` and `renderer.draw`.
4. Reload with `upload_skinned` if topology, rest geometry, UVs, texture identity or skin bindings change. A regular `update` after a full CPU sample restores the CPU vertices and releases the skin bindings. `clear` drops both forms of geometry.

`sample_pose` updates animation tracks, parent transforms, rigid objects and joint palettes. Skinned vertices returned by `model.meshes()` stay at the most recent full CPU sample. Call `sample` if another system needs those positions for a particular frame. This also performs the CPU path's per-vertex checks for singular transforms.

## GPU layout and costs

Each 48-byte immutable input contains a rest position, normal, four u16 joint indices and four normalized f32 weights. [The shader](../src/skin.wgsl) uses scalar arrays for tightly packed triples. It writes positions and normals directly into the existing 32-byte storage/vertex buffer. UVs remain untouched. Each primitive dispatches one 64-lane workgroup per block of up to 64 vertices. One shared palette stores a 64-byte world-times-inverse-bind matrix per joint. Every frame checks each distinct palette once and writes only changed palettes.

Normals use the cofactor matrix of the blended linear transform and its determinant sign, matching the CPU inverse-transpose calculation. An animation with a singular blend can fail CPU sampling. The GPU path assumes valid animation data and retains the rest normal when the transformed normal cannot be normalized. No per-vertex errors are read back during rendering.

The compute path requires little-endian packing, three storage bindings, 64 compute invocations per workgroup and sufficient buffer and dispatch limits for each primitive. An invalid binding, joint index or weight is an asset error. Device limits that are too small select CPU deformation for the whole model. The renderer validates counts and object state on animated GPU frames and skips CPU scans of the immutable geometry.

## Verification

```sh
cargo run --release --locked --example skin_check
```

[The offscreen check](../examples/skin_check.rs) samples the checked-in reef GLB at all 33 keyframes, three in-between times, a repeated pose and a negative seek. It draws each pose and copies all five primitives' output buffers for comparison against a separately sampled CPU model. It checks exact UVs, normalized normals, Euclidean position and normal errors below 0.0001 and per-frame upload bytes. Unsupported devices report `supported: false` in JSON.

The fixture has 8,179 vertices and five joints. The full vertex array occupies 261,728 bytes. All primitives share a single 320-byte palette, so a changed pose uploads 320 palette bytes and a repeated pose uploads zero. `palette_bytes()` excludes immutable data, camera and object uniforms, and diagnostic readback. Buffer sizes alone do not determine frame latency.

### Observed results

On Apple M4 with Metal, the release check passed all 38 samples, covering 310,802 vertex comparisons. The maximum position error was 4.771 × 10⁻⁷ world units and the maximum normal error was 2.458 × 10⁻⁷. UVs matched exactly. The renderer wrote 11,840 palette bytes in total, including zero bytes for the repeated pose.

Chrome WebGPU also passed an interactive reef check with visible pose changes. The numerical readback results above were measured on Metal.

The [offscreen benchmark](benchmarks.md) measured the same clip at 1280 × 800 on the M4. CPU and GPU deformation produced total frame medians of 3.998 and 2.633 ms in one run, then 4.098 and 3.510 ms in a second run. Each path ran sequentially for 180 measured frames after 30 warm-ups. These are host wall times on a shared development machine, including queue waits. Runtime gains can vary with host load and rendering cost.
