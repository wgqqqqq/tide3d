# One million resident instances

Run the [offscreen benchmark](../examples/million.rs) on a native GPU with compute, vertex storage and indexed indirect draws.

```sh
cargo run --release --locked --example million
```

The command prints one JSON object after checking all five views. It fails explicitly if GPU visibility is unavailable or the batch cannot fit in one storage binding. The target is a 1024 × 1024 RGBA8 texture with 4× MSAA. There is no window, presentation, asset download or frame-rate cap.

## What gets drawn

One upload sends 1,000,000 tightly packed transforms and colors, or 68,000,000 instance bytes. The camera moves without another instance upload. The GPU also reserves 8,000,000 bytes for two ID streams and 500,000 bytes for 15,625 blocks of masks and offsets. These figures exclude the CPU snapshot, temporary upload storage, small uniforms, geometry and render targets.

The scene is a permuted 1,000 × 1,000 grid on the XY plane. Adjacent source IDs land in distant cells. A square camera with a 90° field of view looks down −Z from 500 units above the grid. Its world-space footprint is 1,000 units wide. Grid centers lie on half-integers and no box touches a frustum boundary.

Two sizes project to 0.896 and 0.640 pixels. A threshold of 0.75 pixels separates them. The benchmark supplies custom meshes under one plane key, a two-triangle quad and a one-triangle proxy. Both issue indexed indirect draws. This workload stresses visibility, compaction and many tiny primitives. A world made of detailed characters or large shaded surfaces has very different costs.

| View | Eye XY | High | Low | Submitted triangles |
| --- | --- | ---: | ---: | ---: |
| Fully hidden | 1000, 0 | 0 | 0 | 0 |
| Last source ID only | 999, 999 | 1 | 0 | 2 |
| 1% | 990, 0 | 1,250 | 8,750 | 11,250 |
| Half | 500, 0 | 62,500 | 437,500 | 562,500 |
| Full | 0, 0 | 125,000 | 875,000 | 1,125,000 |

An independent CPU check intersects each axis-aligned tile with the camera footprint in world coordinates and computes its projected diameter. Both GPU scans must match the expected high and low counts exactly. The benchmark also compares their resolved images byte for byte, checks the hidden view against the clear color and requires raster coverage in all other views. The last-only case exercises lane 63 of the final block of the partial segment. For a direct-versus-indirect full-detail image comparison, run [driven_check](driven.md#check-correctness-and-timing).

## Parallel scan

Each [visibility workgroup](../src/driven/visibility.wgsl) classifies a block of 64 instances into two bit masks. Up to 32,768 instances use a single 64-lane scan over the blocks. With hierarchical scanning enabled, larger batches partition the blocks into segments of 256 blocks each. A million records therefore require 62 independent scans, with just nine blocks in the final segment.

1. Each segment computes stable, exclusive block offsets for both detail levels. Its first block stores two totals in eight bytes previously used for alignment padding.
2. A second scan replaces those totals with segment offsets. Its last lane writes both indirect draw commands, including zero counts for a fully hidden view.
3. Each visible lane combines its segment offset, block offset and rank in the mask as it scatters the source ID. The ordering within each stream follows the source array.

The extra dispatch uses the same four storage bindings and the same 32 bytes per block as the single-workgroup path. The implementation requires no subgroup features. The default is one workgroup for the prefix scan. Set `app.hierarchical_scan = true` or call `renderer.set_hierarchical_scan(true)` to opt into the additional level above 32,768 records. Switching does not reallocate or re-upload the batch. Lagoon opts in for its particle field.

## Reading the timings

Each view measures both scan modes with identical classification, scatter and rasterization. It alternates AB and BA pairs, discards four warmup frames per mode, then reports nearest-rank P50 and P95 over 24 samples per mode in `serialized_frame_ms`. Each sample starts before command encoding and ends after submission and a blocking device wait. Setup, instance synchronization, CPU reference calculation and diagnostic readback occur outside the timed samples.

These are whole-frame host latencies. The hidden view removes most geometry and shading work while retaining classification, scan and scatter dispatches. The full view includes a million visible primitives or more. Compare distributions on the same hardware and record the backend and visibility fraction. A scan speedup can be hard to distinguish when geometry or host synchronization dominates.

## Measurements on Apple M4 with Metal

This table reports one release run on a shared development machine, with 24 timed frames per scan mode per view. Each view passed the CPU count check, and the two scans differed by zero pixels in every view. The last-only case shaded exactly one pixel. The initial upload transferred 68,000,000 instance bytes. Moving the camera transferred zero additional instance bytes.

| View | Shaded pixels | Single P50 ms | Hierarchical P50 ms | Single P95 ms | Hierarchical P95 ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| Fully hidden | 0 | 4.597 | 5.027 | 6.910 | 6.926 |
| Last source ID only | 1 | 5.648 | 6.088 | 7.270 | 8.455 |
| 1% | 7,051 | 6.149 | 5.525 | 8.387 | 9.111 |
| Half | 401,130 | 17.521 | 16.830 | 22.236 | 22.982 |
| Full | 802,261 | 34.257 | 32.153 | 57.998 | 71.372 |

The hierarchical scan had lower median frame latency at 1%, 50% and 100% visibility, and higher median latency in both nearly empty views. Its P95 was higher in all five views. At full visibility the median fell by 2.104 ms while P95 rose by 13.375 ms using the unrounded measurements. With 24 samples, P95 is the second-slowest frame. Repeat the test under controlled load before choosing a scan mode for a particular device.

In a second run on this shared machine, full visibility produced P50 times of 28.89 ms for a single group and 28.86 ms for a hierarchical scan, with P95 at 37.41 and 37.27 ms respectively. The other four views had higher P95 with the extra dispatch. A third run measured full visibility at 25.51 ms P50 and 29.99 ms P95 for a single group, versus 24.34 ms P50 and 31.72 ms P95 for the hierarchical scan. Here the extra dispatch lowered P95 in the hidden, last-only and half-visible views. All three runs passed all count and pixel checks. The gains varied by view and system load, so the hierarchical path remains opt-in.

## Editing a resident scene

`cargo tide bench million` also runs [million_scene](../examples/million_scene.rs), a second workload using the high-level API. A fixed 256 × 256 view sees 4,096 of the million planes. Each timed frame edits the colors of the first and last plane. The bounded journal supplies two indices, saving a full CPU diff. Color changes leave the previous frame's GPU visibility list valid. The test verifies both counts and raster colors separately.

In one Apple M4 Metal run, 24 frames per mode produced the following results. The host columns include editing, command encoding and submission. The final column divides the elapsed time, including a completion wait after each block of 12 frames, by the measured frame count.

| Visibility reuse | Reclassified batches per frame | Instance bytes per frame | Host P50 µs | Host P95 µs | Block average ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| Off | 1 | 136 | 452.0 | 1,368.3 | 1.857 |
| On | 0 | 136 | 191.6 | 497.4 | 0.282 |

Both configurations update the same two slots. A position change reclassifies that batch. A camera change can reclassify every batch. The timing above measures a fixed view with sparse color edits and should be kept separate from the 1024 × 1024 moving-view scan comparison.

A second run under different system load measured block averages of 3.623 ms with reuse off and 1.500 ms with reuse on. These first two runs used hierarchical scanning. A third run with the default single-workgroup scan measured 2.082 ms with reuse off and 0.594 ms with reuse on. All three runs transferred exactly 136 instance bytes per frame with either setting.
