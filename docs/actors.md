# Dynamic actors

The [actor replay](../examples/actors.rs) connects ECS steering to [skinned crowds](crowd.md). Supply a stable slot per live entity. The ECS stores positions, behavior and identity. Each view owns its animation and rendering buffers.

## Move an actor

```rust
let school = app.load_crowd("examples/data/reef.glb", 100, |i| {
    (Instance::new(0xffffff).at(i as f32 * 5., 0., 0.),
     Playback { offset: i as f32 * 0.17, speed: 1. })
}).await?;
app.crowd(school)?.set_position_at(3, 1., 2., 0.)?;
app.crowd(school)?.set_playback_at(3, Playback { offset: 0.25, speed: 0. })?;
```

Use `app.animation_time` in seconds to advance independent phases and speeds. A zero speed fixes a pose at its offset. To change all actors with one callback, run this in your presentation update.

```rust
app.crowd(school)?.update(|i, placement, clock| {
    let p = world.position(entities[i]).unwrap();
    *placement = placement.at(p.x, p.y, p.z);
    clock.speed = 1. + (i % 5) as f32 * 0.05;
})?;
```

The [editor](../src/crowd/actors.rs) stages and validates a whole batch before applying it. For sparse changes, call the indexed setters on one borrowed editor. Slot indices are fixed within a group. The owner is responsible for mapping entity handles to these slots and retiring mappings when entities despawn. Replacing `app.scene` invalidates the old group handle.

## Uploads and culling

Placements and clocks have separate revisions. Each view skips unchanged blocks of 64 slots and combines adjacent changed rows. After 63 contiguous ranges in one stream, it widens the last write to cover remaining edits, bounding queue calls. A hidden group catches up when shown again. `view.crowd_uploads()` reports only dynamic slot writes. It excludes initial allocation and per-frame uniforms.

For large opaque groups, opt in with `app.crowd(school)?.set_cull_radius(Some(4.))?`. Pick the local sphere radius to cover **every animated pose** relative to the actor's origin. The value 4 is for the bundled Reef fixture. An undersized radius can clip geometry. The [compute pass](../src/crowd_cull.wgsl) projects the frustum planes into the actor's local frame, retaining nonuniform scale and parent transforms.

The GPU compacts clocks and placements together, produces a dispatch command for animation and an indexed draw command for skinning. The final 64-lane workgroup can include unused poses. Visible actors use full-detail geometry. Offscreen clocks advance from shared absolute time. The source buffers and palette capacity still cover the whole group. `FrameGraph::crowd_actors` counts source slots. For a GPU visible count, enqueue `view.copy_crowd_count(group, encoder, dst)` after encoding, supplying a four-byte or larger `COPY_DST` buffer. Normal rendering needs no readback.

Set `None` or disable `app.gpu_driven` to pose and draw all actors. The existing GPU crowd requirements still apply. An unsupported indirect backend or oversized placement binding falls back to all actors.

## Replay

```sh
cargo run --release --locked --features models --example actors
```

The [example](../examples/actors.rs) spawns 10,000 world entities and pursues an individual moving waypoint for each of them. Their slots use the same skinned Reef mesh with varying phases, speeds and tints. All 10,000 moved after 60 fixed steps. The example edits the crowd on every tick and captures the result every fifth tick. It then compares three camera views to all-actor sampling and drawing. It also changes a hidden actor, shows it again, and checks a second view with skipped frames.

The [recorded run](actors-report.json) used Apple M4 Metal at 1024 × 640, RGBA8 with four samples. Images are written to `target/actors/close.png` and `target/actors/all.png`.

| Camera | Visible count read from GPU | Pose workgroups implied by count | Pixels different from unrestricted rendering | Largest channel delta out of 255 |
| --- | ---: | ---: | ---: | ---: |
| Near | 96 | 2 | 945 | 6 |
| Entire school | 10,000 | 157 | 0 | 0 |
| Looking away | 0 | 0 | 0 | 0 |

The shader performs three visibility dispatches. The first records two 32-bit masks per workgroup. The second scans 157 blocks in order. The last gathers the survivors into stable source order before animation and drawing. Each view retains the additional buffers after first use. The near camera's mean absolute RGB delta was 0.000671 in 8-bit units. Two independent views with the same initial inputs also differed slightly, with 13 pixels differing by one channel level. The check bounds mean error below 0.015 in 8-bit units and allows fewer than 32 pixels with a channel delta above eight. These bounds apply to this fixture, resolution and sample count.

Each dense snapshot sent a single 680,000-byte placement write. One changed actor and clock sent 68 + 8 bytes. Unchanged states sent zero actor bytes. CPU timing includes the patrol and publication loops separately, excluding rendering and readback. This workload tests independent movement, animation and culling. It excludes pathfinding, contact simulation and inter-agent avoidance. The skinned model is a fish with five joints. The results do not predict the cost of a humanoid rig or a complete game frame.
