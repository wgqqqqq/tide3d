# Components and fixed-step jobs

Attach Rust values to the same [World and Entity](world.md) handles used for movement, triggers and nearby queries. A system is a function or closure registered with a [Schedule](../crates/tide3d-world/src/jobs.rs). Systems run in registration order, with a barrier after each batch of parallel row work.

```rust
use tide3d::world::{Jobs, Schedule, Shape, Vec3, World};

struct Velocity(Vec3);

let mut world = World::new([-500.; 2], [500.; 2]);
let ship = world.spawn(Vec3::ZERO, Shape::Actor);
world.insert(ship, Velocity(Vec3::X * 6.));

let mut systems = Schedule::new(Jobs::auto());
systems.add(|world, tick| {
    world.update_actors::<Velocity>(tick.jobs, |_, p, v| p + v.0 * tick.delta);
});

// Call once per Game::fixed_update.
systems.run(&mut world);
let position = world.position(ship).unwrap();
```

Keep the schedule and world in the game. Each call to `run` advances the schedule by one 60 Hz tick starting at 1. The [game loop](runtime.md) already controls the number of fixed steps in a frame. Use the presentation callback for copying positions into scene nodes or compact instance slots.

## Components

- Any owned `Send + Sync + 'static` value qualifies. Define separate types for distinct meanings. `insert` replaces the value for that entity and type, returning false for stale or foreign handles. Use `get::<T>`, `get_mut::<T>` and `remove::<T>` for individual values.
- Each [column](../crates/tide3d-world/src/ecs.rs) stores packed values, their entity handles and a sparse slot-to-row lookup. Lookup checks the world and generation. Despawn removes its row from every attached column before the slot can be reused. Removal moves the last row into the gap. Save entity handles across edits.
- `query::<T>()` and `query_mut::<T>()` give packed rows. `query2::<A, B>()` visits entities carrying both components in A's packed order. Independent insertion orders work. Collect structural edits and apply them after iterating.
- `for_each_mut::<T>` mutates independent rows. `for_each_pair::<A, B>` updates A using B from the same entity. Pass distinct types. Each operation completes before returning.
- `update_actors::<T>` visits world slots, selecting live actors with T. Return a new absolute position. Like teleport, it clamps XZ and bypasses obstacle and trigger tests. Invalid targets retain the previous position. A selective nearby query rebuilds its grid after a bulk update. Use `step` or `move_by` when contact events matter.

## Scheduling

`Jobs::serial()` runs on the calling thread. `Jobs::new(4)` permits up to four participants including the caller. `Jobs::auto()` uses the host's available parallelism. Construct the policy once. The default grain targets at least 2,048 rows per participant. Adjust with `with_grain` after measuring. Native jobs create scoped threads for a batch. Workers claim disjoint chunks, with no per-row lock. If thread creation fails, the remaining participants and caller drain the queue. Wasm uses the same operations sequentially.

Update only the assigned row when order matters. A parallel visit has no defined invocation order. For side effects such as issuing audio commands, write intents into components, then collect in a separate ordered system. A row callback can read other columns through the typed join. Systems are sequential, with no persistent worker pool or automatic conflict analysis.

## 100,000 moving entities

```sh
cargo test --locked -p tide3d-world
cargo run --release --locked --example ecs
```

The [example](../examples/ecs.rs) gives each actor a turn rate, phase and speed. A two-column system computes velocities from the simulation tick. A second system integrates positions. The two worlds alternate measurement order. Outside timing, every position and velocity component is compared bit for bit after every step. The final check requires all actors to have moved.

The [Apple M4 result](ecs-report.json) covers eight warmup and 96 measured ticks with 10,400,000 actor-step comparisons and zero mismatches. Distinct thread IDs are sampled on the first warmup steering pass. Timings include scoped thread creation and joining. Percentiles use nearest ranks.

| Policy | Threads observed | P50 ms per tick | P95 ms per tick |
| --- | ---: | ---: | ---: |
| Serial | 1 | 0.684 | 1.677 |
| Up to four participants | 4 | 0.571 | 1.098 |

This measures CPU steering and integration in a release build on a shared machine. It excludes collision detection, navigation, asset streaming, animation, rendering and presentation. The comparison establishes replay agreement for these two schedules on this build. Cross-device floating-point behavior and sustained frame rate remain unmeasured.
