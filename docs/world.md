# Game worlds and buoy collection

Run `cargo run --locked --example island -- --mission` to collect three striped buoys and return to the wooden pier. Steer with **WASD** or the arrow keys, drag to orbit, scroll to zoom and press **R** to restart. Approach each beacon closely enough to extinguish its lamp and remove the float. Visit them in any order. The pier stays open for sailing until the last pickup, then the next approach docks the boat.

The [shared island simulation](../examples/common/game.rs) uses [tide3d-world](../crates/tide3d-world/src/lib.rs) for timing, movement and interactions. This crate depends only on `tide3d-core`. It accepts elapsed seconds and world-space vectors from the host and runs without a window, GPU or system clock.

## A controller and a pickup

```rust
use tide3d_world::{FixedClock, Shape, Vec3, World};

let mut world = World::new([-8., -6.], [8., 6.]);
let player = world.spawn(Vec3::ZERO, Shape::Actor);
let pickup = world.spawn(Vec3::X, Shape::Trigger { radius: 0.25 });
let mut clock = FixedClock::default();

// Supply the elapsed interval once per frame. This frame contains two ticks.
for _ in 0..clock.ticks(1. / 30.) {
    let motion = world.step(player, Vec3::X * 30.).unwrap();
    if motion.entered.contains(&pickup) {
        world.despawn(pickup);
    }
}
assert_eq!(world.position(player), Some(Vec3::X));
assert_eq!(world.position(pickup), None);
```

- `FixedClock` runs at **60 Hz**, carries fractional ticks forward and accepts at most six ticks of elapsed time per frame. Zero, negative and nonfinite intervals contribute no time. Call `reset()` on a restart.
- **Every entity belongs to one world.** A removed entity becomes invalid immediately. Reusing its slot advances the generation, and a slot that reaches the generation limit retires permanently. Lookups and movement return `None` for stale or foreign handles. The island keeps only each buoy's `NodeId` and binds it to its trigger with `world.bind_object(trigger, node)`. Despawn removes that binding while the scene retains the hidden buoy for reset.
- `step` takes **velocity** in units per second. `move_by` takes **displacement**. Both preserve the actor's Y coordinate and clamp the destination to the XZ bounds. Supply finite positions, positive finite radii and a starting position in open space. `teleport` clamps positions but bypasses obstacles and triggers, which lets the island reset or snap to a dock.
- **The actor is a point.** Include its clearance in each elliptical obstacle's X and Z radii. The swept segment must stay outside the obstacle's interior. Any penetration cancels the entire move and clears its events. `blocked_by` identifies the first blocking slot. Actors pass through one another.
- Moving from outside a trigger circle into or across its interior emits **one entry**. Starting inside it, staying inside it or touching its rim emits none. The world lends the caller a reusable event slice in slot order. Read it before changing the world.

A move scans the allocated slots once, including free slots. This suits small playfields with a few actors and interaction zones. The movement solver has no rigid-body dynamics, mesh collisions or vertical collision tests.

## Link an entity to a scene object

[World bindings](../crates/tide3d-world/src/identity.rs) reuse the existing ECS slots. An entity can have one bound object. A repeated bind to the same pair succeeds. Replacing either end requires an explicit unbind. Querying an unbound object, a stale entity or a foreign entity returns `None`.

```rust
use tide3d::{Mat4, Scene, Vec3};
use tide3d::world::{ObjectId, Shape, World};

let mut scene = Scene::new();
let node = scene.group(None, "response", Mat4::IDENTITY);
let mut world = World::new([-4.; 2], [4.; 2]);
let actor = world.spawn(Vec3::ZERO, Shape::Actor);
assert!(world.bind_object(actor, node));
assert_eq!(world.entity_for_object(node), Some(actor));
assert_eq!(world.object_id(actor), Some(ObjectId::Native(node)));
assert!(world.despawn(actor));
assert_eq!(world.entity_for_object(node), None);
```

Native `NodeId` keeps its scene ownership. A [SceneState](../src/scene_state.rs) node uses the positive 24-bit ID from the hosted game. Bind that number with `world.bind_object(actor, id)` and query its current pose via `scene_state.get_entity(&world, actor)`. Pair each world with one runtime ID namespace. A native handle and a runtime number occupy different variants of `ObjectId`. Removing a presentation node leaves its simulation binding intact for reattachment. Bindings never copy transforms or transfer ownership of assets.

## Find nearby entities

Use `World::nearby` for a circular query in the XZ plane. It checks the center of every matching actor, obstacle and trigger. The circle includes its rim and ignores Y coordinates and shape radii. A zero radius finds exact XZ matches. A negative radius or a nonfinite argument yields an empty slice.

```rust
use tide3d_world::{Shape, Vec3, World};

let mut world = World::new([-100., -100.], [100., 100.]);
let boat = world.spawn(Vec3::ZERO, Shape::Actor);
let lamp = world.spawn(Vec3::new(3., 9., 4.), Shape::Trigger { radius: 1. });
let center = world.position(boat).unwrap();
let hits = world.nearby(center, 5.);
assert_eq!(hits, &[boat, lamp]);
```

The result is a borrowed slice in slot order. It can include the querying actor. Copy handles that must survive the next world operation. Despawning or reusing a slot invalidates the previous handle.

The [sparse grid](../crates/tide3d-world/src/spatial.rs) is built on the first selective query in a world with at least 128 allocated slots. Each cell spans eight world units per axis. Initial construction scans the slots once. Spawn, despawn, teleport and motion keep the index current. Moving inside one cell leaves its membership unchanged. Candidates pass an exact distance check and the matching handles are sorted by slot. The world reuses its output buffer.

Small worlds and broad queries covering more than one cell per eight allocated slots use a linear scan. This bounds the cost of large radii and avoids building a grid for the island's handful of entities. Local queries benefit most from sparse, evenly distributed centers. Dense clusters can concentrate many candidates in one cell. The swept collision solver still scans every slot to preserve its handling of long movements and obstacles of arbitrary size.

## Reproduce the mission

```sh
cargo test --locked -p tide3d-world
cargo test --locked --example island game::tests
cargo run --locked --example island -- --mission-replay
```

After reset, pass consecutive zero-based ticks to `mission_frame`. It steers through the same controller as live input. The mission starts with 931 visible cubes. Each pickup removes one trigger and hides an 11-cube group. Reset restores the groups and spawns replacements for removed triggers. The baseline `Island::new()` retains its 898 cubes, passable offshore rocks and original 156-tick replay.

| Completed ticks | Collected | Visible cubes | Pier |
| ---: | ---: | ---: | --- |
| 63 | 1 | 920 | Locked |
| 247 | 2 | 909 | Locked even when crossing the harbor |
| 509 | 3 | 898 | Ready |
| 663 | 3 | 898 | Docked at `(-0.42, 0.03, 5.92)` |
