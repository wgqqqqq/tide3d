# GPU animation for 10,000 actors

The [crowd example](../examples/crowd.rs) animates a grid of 100 × 100 actors. Each actor has a placement, tint, playback speed and phase. One compute dispatch evaluates the original glTF animation tracks and skeletons. One indexed instanced draw applies four-weight skinning to the selected skin's full geometry.

For editable groups, sparse placement and playback changes, ECS motion and optional GPU culling, see [dynamic actors](actors.md). The standalone baseline below uses a fixed placement grid.

## Reproduce

Run these commands from the repository root on a device supporting the storage and compute limits below. Reef is checked in. The second run uses the pinned [Khronos sample](khronos.md).

```sh
cargo run --release --locked --features models --example crowd
python3 tools/khronos.py
cargo run --release --locked --features models --example crowd -- --figure
```

Each run prints JSON and saves a full grid and a central 4 × 4 close-up in `target/crowd/`. [Rigged Figure](https://github.com/KhronosGroup/glTF-Sample-Assets/tree/6927e3f720516e33929f0361d564a2c075f4b3d2/Models/RiggedFigure) by Cesium, © 2017, is licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). These views repeat the original animated geometry with instance tinting and vertex lighting. Reef uses the engine's [fish asset](assets.md).

## Add a group to an App

The [school example](../examples/school.rs) runs with `cargo tide run desktop school`. Load a path with `app.load_crowd(path, count, make).await?`, where `make` returns an `(Instance, Playback)` pair per actor. The first skinned primitive selects the skin. Repeating the path shares a decoded source within the scene. The explicit `app.add_crowd(model, skin, count, make)?` also accepts an existing `Arc<Model>`. Set `app.animation_time` each frame. Move or hide the returned node with `app.object(group)`.

Switch a group between [named clips](characters.md) with `app.play(group, "Walk", 0.25)?`. Use `app.play_once(group, "Wave", 0.2)?` for one-shots. Each actor retains its phase and speed.

The scene path holds CPU source data for rebuilding each view and allocates one GPU batch per group. It writes camera and group matrices in addition to animation time. It shares four-sample depth with ordinary opaque meshes. Hidden groups skip sampling and drawing. An unsupported device reports a preparation error. The measurements below use standalone single-sample batches.

## Integrate a batch

Enable the `models` feature. Decode a GLB once and get the desired skin index from `model.skin_binding(primitive)`. Supply one [Instance](../crates/tide3d-core/src/lib.rs) per actor. Each holds a transform and an sRGB tint. A [CrowdBatch](../src/crowd.rs) owns the uploaded resources after creation.

```rust
use tide3d::crowd::{CrowdBatch, Playback};

let clocks = [Playback::default(), Playback { offset: 0.25, speed: -0.5 }];
let batch = CrowdBatch::new(device, &model, skin, &clocks, &placements, format)?;
batch.set_view_projection(queue, camera.view_projection(aspect))?;

// Once per frame, before beginning the render pass
batch.animation().sample(queue, &mut encoder, seconds)?;
// In a single-sampled color pass with Depth32Float cleared to 1
batch.draw(&mut pass);
```

Submit the frame before sampling again. The host owns the encoder and attachments. The camera can change independently. Call `batch.set_instance(queue, slot, &placement)` to move one actor, or `batch.animation().set_playback(queue, slot, clock)` to change one clock. Offsets are in seconds at the start of each action, which is host time zero by default. A speed of zero holds that offset. To change speed continuously T seconds into a clip, set the new offset to the desired clip time minus T times the new speed. Keep the host time near zero for f32 precision.

For custom materials, create `Crowd::new(device, &model, skin, &clocks)` and bind `crowd.palettes()` as a read-only storage buffer in your own shader. Index its column-major 4 × 4 matrices with `actor * crowd.stats().joints + joint`. Apply the placement to the skinned result. The provided [draw shader](../src/crowd_draw.wgsl) uses a single opaque batch with material base colors, a tint and vertex lighting. It omits textures, rigid parts, other skins, shadows, visibility culling and LOD.

## GPU work and storage

The loader exposes a [compact skeleton](../crates/tide3d-gltf/src/pose.rs) with the necessary non-joint ancestors in parent-first order. It borrows canonical LINEAR and STEP tracks for every clip. The [compute shader](../src/crowd.wgsl) assigns one lane to each actor, wraps the signed time for loops or clamps one-shots, locates adjacent keys by binary search, interpolates TRS and composes the hierarchy. Rotation uses shortest-path spherical interpolation with normalized linear interpolation for nearly equal rotations. The final palette contains world times inverse-bind matrices in the skin's original joint order. There is no CPU pose loop in the timed path.

Each actor needs 8 bytes for its clock, 64 per hierarchy node for scratch and 64 per joint for the final palette. Initial geometry, the shared clips and placements are uploaded once. A frame with a stationary camera and no edits writes 16 bytes of animation controls or 48 during a fade. An edited clock costs 8 bytes, an edited placement 68 and a changed camera 64. Storage figures in the report exclude render targets, allocator overhead, geometry and the placement buffer.

The compute pass requires six storage buffers, one uniform, 64-lane workgroups and sufficient buffer and dispatch limits. Construction returns an error on insufficient limits. Hosts can use the [existing CPU path](skinning.md) for selected actors. A batch has a fixed population, one skin and a shared set of clips. This benchmark loops the first clip. Independent game AI, physics, root-motion integration, clip blending and actor lifecycle management sit outside this benchmark.

## Measurements on Apple M4 with Metal

Both [recorded runs](crowd-report.json) used release builds, a stationary orthographic camera, a 1600 × 1600 sRGB target and single-sample depth testing. Each mode had four warm-up frames and 24 measured frames. Order alternated each frame. Times include host encoding, queue submission and blocking for GPU completion. They exclude initialization, presentation, diagnostic copies, CPU validation and PNG output. Quantiles use nearest rank. The machine was shared with other development tasks.

| Asset | Joints per actor | Source vertices per actor | Triangles submitted per draw | Pose P50 / P95 ms | Pose and draw P50 / P95 ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| Rigged Figure | 19 | 370 | 2,560,000 | 2.17 / 5.34 | 6.86 / 10.67 |
| Reef | 5 | 8,179 | 147,840,000 | 1.54 / 5.57 | 76.77 / 81.69 |

The pose-only pass computes palettes and issues zero draws. The full pass repeats sampling, performs skinning in the vertex stage and renders all actors. Reef spends far more time rendering its full geometry despite having fewer joints. Geometry LOD is the next experiment for small projected actors.

The check reads every matrix component at zero, the loop boundary, a negative time and a fractional time. It includes forward, reverse, frozen and edited clocks. The CPU reference uses `Model::sample_pose` at the wrapped time for each actor. Across 760,000 Rigged Figure matrices and 200,000 Reef matrices, the maximum absolute component errors were 1.26 × 10⁻⁶ or less and 2.03 × 10⁻⁶ or less respectively, below the 0.0001 threshold. Every grid cell had visible pixels in both captured frames. The image must change between samples. Pixel coverage checks exercise the draw, while numerical comparison covers the palettes. This benchmark does not validate exact per-vertex or pixel agreement with an independent renderer.
