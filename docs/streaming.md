# Streaming cells under a CPU payload budget

[WorldPartition](../crates/tide3d-world/src/partition.rs) chooses keys around a player. [AssetStream](../crates/tide3d-assets/src/stream.rs) admits keys under a byte ceiling and publishes snapshots through the [asset cache](resources.md). The host decides which snapshots to draw. Neither crate needs a GPU.

## Native integration

The [complete example](../examples/streaming.rs) bakes a distinct pose and transform per cell from the same Reef GLB. A manifest would usually supply each key's cost. Here one probe decode provides the shared upper bound.

```rust
let map = WorldPartition::new(16., 1)?;
let mut stream = AssetStream::background(budget, Tile::payload, 2,
    |cell| Tile::load(cell, false))?;

// Replan on cell changes, before polling the worker.
stream.plan(map.cells(player)?.map(|key| (key, bytes)))?;

// Poll once each frame, including frames with a stationary camera.
stream.pump(1)?;
if let Some(tile) = stream.get(&key) {
    // Use tile.meshes. Drop the snapshot when the reader is done.
}
```

Each 16-unit cell covers a half-open XZ interval. Flooring maps X = −0.25 to cell −1. A radius of one visits nine cells in order of squared distance between cell centers, breaking ties by Z then X. The order stays fixed within a cell. A position whose neighborhood exceeds the signed 32-bit grid returns an error.

## Admission and lifetime

- Supply positive, stable per-key ceilings in descending priority. Duplicate keys share one request. An oversized key is skipped so smaller items can still fit. Conflicting ceilings leave the previous plan intact.
- The stream reserves space before loading. A measured payload above its reservation fails publication. A failed key stays reserved while requested. Check `error` and call `reload` explicitly to retry. A replacement failure preserves the last good revision.
- Unused completed values stay warm in most-recently-demanded order, subject to remaining space. Within one plan, higher priority wins ties. Repeated reads do not change the order. Leaving the managed set invalidates unfinished tickets, including on immediate re-entry with the same key.
- One native decoder owns two slots in this example. Each slot covers queued, running or completed work until retirement. `pump(1)` retires at most one result, including stale results and errors, then fills spare slots. `pump(0)` dispatches without publication. An already running decode can finish after eviction.
- On Wasm or with custom I/O, use `AssetStream::new(budget, measure)`, the same `plan`, then `next_job()`. Fetch using `job.key()`, skip obsolete work with `job.is_current()`, and call `job.complete(result)` on the host. Dropping a job cancels it. The host controls concurrency and the number of completions per frame.

## Replay and counters

```sh
cargo test --locked -p tide3d-assets -p tide3d-world
cargo run --release --locked --example streaming
```

The [native replay](streaming-report.json) waits for each position to settle except the jump. It exercises worker I/O, CPU decode and cache publication without a display or network connection.

| Stop | Cell X | New publications | Resident bytes | Retired bytes | Outstanding worker slots |
| --- | ---: | ---: | ---: | ---: | ---: |
| Home | −1 | 5 | 13,992,160 | 0 | 0 |
| East | 0 | 3 | 13,992,160 | 0 | 0 |
| Jump | 20 | 0 | 0 | 2,798,432 | 2 |
| Return | −1 | 5 | 13,992,160 | 2,798,432 | 0 |

Five of nine cells fit. Moving east retains two. The immediate reversal invalidates two dispatched tickets and three unsent tickets. A reader holds the original home snapshot through the return. Dropping it brings retired bytes back to zero. A truncated GLB then fails to replace the live home tile, followed by a successful retry. The run accounts for all 20 tickets with 14 publications, five stale tickets and one rejected decode.

The budget covers the active and warm CPU payloads. Each tile counts populated vertex and index slices and one copy per distinct RGBA image within the tile. Each independent tile decode owns its images. `reserved_bytes` includes pending keys. `resident_bytes` counts measured published versions. `retired_bytes` counts replaced and evicted versions while their snapshot wrappers remain alive. Separately cloned subresources, decoder scratch space, queued results, file buffers, allocator overhead, GPU uploads and VRAM fall outside this budget. The replay checks byte and publication bounds without measuring frame rate.
