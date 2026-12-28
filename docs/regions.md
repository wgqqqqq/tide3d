# Region ownership

[Regions](../src/paging/regions.rs) gives a moving cell window a single owner for ECS actors, local instances, CPU assets and GPU page demand. Start with just the window. Configure optional instances and pages before the first update.

```rust
use tide3d::{prelude::*, paging::Regions};

let mut regions = Regions::new(16., 2, 1)?
    .with_instances(Geometry::Box, 1, |_, _| {
        Instance::new(0x76ba65).at(8., -0.5, 8.).scale(16., 1., 16.)
    });

let frame = regions.update(&mut app, eye)?;
for visit in frame.entered {
    let actor = regions.spawn(visit, Vec3::new(8., 0., 8.)).unwrap();
    regions.world_mut().insert(actor, visit);
}
app.camera.eye = regions.view().local(eye);
app.camera.target = regions.view().local(target);
```

Keep the manager across frames. Supply absolute `[f64; 3]` coordinates for the eye and target. Each cell uses the XZ lower corner at world height zero. The callback builds one instance group per cell using local offsets. Crossing a single edge in this 5 × 5 window repopulates five existing groups. The other 20 keep their data and shift with the origin.

Add `.with_terrain(0x80b960, height)` to make the [terrain](terrain.md) follow the same cell window. A second unrelated terrain is rejected. Clear the regions before switching to a different surface.

## Visits and ownership

- `region(cell)` returns the current visit. `active()` visits cells nearest first. A visit carries a generation-checked root entity with a `Cell` component. Attach resource handles to the root with `world_mut().insert(visit.root, resource)`.
- Exit despawns the root and registered actors, dropping their components before recycling the slot. A shared resource survives while another owner retains a reference. The `exited` list contains expired handles for external cleanup. A return to the same coordinates has a new root.
- Use `regions.instances(&mut app, visit)` to edit a live group. A late callback carrying an expired visit receives `None`. Private node handles prevent old callbacks from targeting the next occupant.
- The local [world](ecs.md) holds movable actors. An actor spawned through the manager stays owned by the original visit even if it crosses a boundary. Call `regions.transfer(actor, old_visit, new_visit)` while both visits are active to transfer ownership. It preserves the entity handle, transform and components. Invalid actors and expired visits are rejected. Direct `world_mut().spawn` calls create unmanaged entities whose lifetime and coordinate adjustment belong to the caller. Keep the root itself under manager control.
- The manager binds to one scene. Call `regions.clear(&mut app)?` before retiring it or restarting. Scene nodes are append-only. Clear hides and keeps the slots for reuse by this manager. Reuse it across restarts to bound the node count.

## Geometry pages

Add `.with_pages(128 << 10)?` to the builder for a ceiling of 128 KiB per requested representation. The CPU reservation is the page limit times the sum of the coarse and fine cell counts. A 5 × 5 window with 3 × 3 fine coverage reserves 34 ceilings. CPU demand changes on boundary crossings. The [GPU pool](paging.md) has separate capacity and transfer limits.

```rust
// Host-side loader. A worker or async fetch may retain each individual job.
while let Some(job) = regions.next_job() {
    let key = *job.key();
    let payload = load_page(key);
    job.complete(payload);
}
let uploads = regions.upload(&mut pool, &queue);
for visit in regions.active() {
    if let Some((detail, slice)) = pool.page(visit.cell) {
        // Draw the best complete representation using the cell's local transform.
    }
}
```

Return nonempty, four-byte aligned `Vec<u8>` values in `Result<_, String>`. Use `job.is_current()` before costly work. A stale completion cannot publish. Retry failed or invalid payloads with `regions.retry(key)`. Use `pool.range(key)` and `pool.buffer()` for an exact published representation.

Upload once before drawing and submit before the next upload. Use `regions.upload` with a dedicated pool. It verifies source identity even if a trip away and back took place between GPU frames. Old complete pages and partial writes are discarded before any new draw. Call upload once after clear to retire published ranges. Pool storage remains allocated for reuse. Drop the pool to release the buffer.

## Verification

```sh
cargo test --locked -p tide3d --lib paging
cargo run --release --locked --example regions
```

The [Metal replay](regions-report.json) uses [small diagnostic pages](../examples/regions.rs) to force partial uploads. The camera starts near one billion world units. It teleports away and returns between submissions, keeps one CPU snapshot alive, drops a late job and crosses 64 more cell edges. A 3 × 3 window reused 192 slots over those crossings. All 491 published page readbacks across 75 submissions matched the current CPU bytes. The 20-byte upload limit held. After clear, the scene had zero visible region instances and the pool had zero published pages. These checks measure ownership and data integrity. They exclude terrain draw costs, texture streaming and physical device memory overhead.
