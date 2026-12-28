# GPU frustum culling for instanced boxes

`Renderer::new` and `Renderer::with_finish` draw directly by default. Enable culling once on the renderer that owns the view. Either mode uses the host's frame, queue and submission schedule.

```rust
let mut renderer = Renderer::new(device);
let enabled = renderer.set_gpu_culling(device, true);
let instance_bytes = renderer.sync(device, queue, &boxes);
renderer.draw(frame, &camera);
```

`set_gpu_culling` returns the effective mode. Pass `false` to release the compute resources. `gpu_culling()` reports the current mode after a resize or sync. The renderer checks storage binding size, compute limits, and dispatch dimensions against the allocated capacity. If an expansion exceeds those limits, it falls back to direct drawing. Vulkan, DX12, macOS Metal and browser WebGPU are eligible. On iOS Metal, [request the adapter features](driven.md#limits-and-counters) when creating the device. A missing indirect feature, an unsupported simulator or an unrecognized backend falls back to direct box drawing.

For the desktop demo set `TIDE_GPU_CULLING=1` and run `cargo tide run desktop`. In a browser open [the opt-in mission](http://127.0.0.1:8042/?mission&cull) on the development server. The automated native mission replay requests culling as well.

## Work per frame

The compute path reuses the same camera and 68-byte input instances. It classifies 64 boxes per workgroup by projecting the center and three oriented half axes through the orthographic camera. A small outward tolerance keeps boundary cases. The result is a conservative frustum test. It does not test occlusion.

The second dispatch dimension gives the camera and directional light independent frusta. Each group emits two visibility masks. One invocation per frustum computes the group offsets in order and writes the indirect arguments, including a zero instance count on empty frames. A final parallel dispatch scatters the surviving boxes using population counts within each mask. This preserves the source order for equal-depth geometry. Both passes issue a single indirect draw each. An offscreen caster can still reach the light buffer and cast a visible shadow.

Extra GPU allocations include two 68-byte output slots per input slot, 32 bytes per 64 inputs for the two mask lists, a 16-byte count uniform and 32 bytes of indirect arguments. The count uniform is written every frame. `sync` still measures only changed input instance bytes. No visibility data returns to the CPU unless the host calls `copy_visible_count` or `copy_draw_counts` immediately after a draw with a nonzero target size. Provide a `COPY_DST` buffer with four bytes for the camera count or eight bytes for camera and light counts in that order and submit the same command encoder. Direct rendering returns `false` and skips this copy.

## Reproduction

```sh
cargo run --release --locked --example cull_check
cargo run --release --locked --example cull_check -- --large
```

The [offscreen check](../examples/cull_check.rs) compares pixels and reads the indirect count for 32,769 or 262,145 boxes with 188 camera survivors and 3,297 light survivors, including boundary boxes and a depth tie. It also checks a visible shadow from an offscreen caster, camera changes, capacity growth, empty draws and re-enabling after an upload.

The JSON reports P50 and P95 host wall time in milliseconds. Each path gets six warm-up frames and 40 measured frames at 512 × 320, alternating order and waiting on each submission. Readback and uploads of static instances are outside the timed loop. These are serialized latencies including shadow rendering, including CPU and queue overhead. Measure the actual scene before enabling this optimization. The extra dispatches, serial group scan and scattering can outweigh vertex savings for small or mostly visible batches.

## Two Metal trials

These are P50 milliseconds from two release runs on an Apple M4. The machine was shared with other workloads. Both grids keep the visible content constant and add offscreen boxes. The comparison tests an unusually sparse view.

| Instances | Direct, trial 1 | Indirect, trial 1 | Direct, trial 2 | Indirect, trial 2 |
| ---: | ---: | ---: | ---: | ---: |
| 32,769 | 4.396 | 4.786 | 4.625 | 5.083 |
| 262,145 | 15.752 | 6.357 | 16.524 | 7.209 |

Both sizes produced zero differing pixels on Metal. The default island renderer retains direct drawing. Varying the camera, device and fraction of visible boxes can change the result.
