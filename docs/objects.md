# Build a scene with objects

An `Object` describes a shape and its local pose. Add it to a `Scene` and keep the returned `NodeId` to change it later. The scene owns the object. The same handle works across frames.

```rust
use tide3d::{Object, Scene};

let mut scene = Scene::new();
let arm = scene.add(Object::group().named("orbit"));
let ball = scene.add_to(arm, Object::sphere(0xff7f50).at(2., 0., 0.));
scene.add(Object::cube(0x2288bb).scale(1., 2., 1.));

// In the frame callback, rotate the orbit and recolor its child.
scene.object(arm).rotate_y(0.02);
scene.object(ball).set_color(0x55eecc).set_scale(0.8, 0.8, 0.8);
```

## Add a window or canvas

Use `features = ["app"]` on your `tide3d` dependency. The [starter](../examples/hello.rs) uses `App::new()`, which creates a scene and a perspective camera without opening a device. The first call to `app.run(...)` or `app.show()` starts the platform host. Pass the handles from `app.add(...)` into a `move` callback. The callback runs before rendering, so a pose edit appears in the same frame.

```rust
use tide3d::prelude::*;

fn main() -> AppResult {
    let mut app = App::new();
    app.camera = PerspectiveCamera::new(50., 0.05, 100.).at(0., 1.2, 6.);
    app.background = 0x081122;
    let arm = app.add(Object::group());
    app.add_to(arm, Object::sphere(0x88ddff).at(1.5, 0., 0.));
    app.add(Object::torus(0xff8844));
    app.run(move |app, time| {
        app.object(arm).rotate_y(time.delta);
    })
}
```

The camera constructor takes a vertical field of view in degrees and positive near and far planes. Use `.looking_at(x,y,z)` to change its target. The host supplies the aspect ratio from the drawing surface. `time.delta` starts at zero and is capped at 0.1 seconds. `time.elapsed` accumulates those deltas and `time.aspect` follows resizes. Use a [fixed step](world.md) for gameplay that requires reproducible timing.

The desktop host opens one window, closes on Escape and returns any startup error. The browser starts asynchronously on the first canvas, shows errors through `#error` and the console, and stops when the element is removed. Use `app.show()` to draw only on initial presentation and refresh. For an existing event loop and device, construct one `SceneRenderer` per view and call `view.render(frame, &mut app)?` before submitting the encoder. The `app` feature is only needed for the built-in hosts.

## Create and edit

Choose `Object::cube`, `sphere`, `cylinder`, `cone`, `torus` or `plane` and pass a packed `0xRRGGBB` sRGB color. `Object::new(geometry, color)` takes an explicit [geometry](geometry.md). A group has no geometry and ignores color changes. Builders can be cloned before insertion to give each instance an independent pose.

| While building | After insertion with `scene.object(id)` | Meaning |
| --- | --- | --- |
| `.at(x, y, z)` | `.set_position(x, y, z)` | Position relative to the parent |
| `.rotate(x, y, z)` | `.set_rotation(x, y, z)` | Absolute local rotation in XYZ Euler radians |
| `.scale(x, y, z)` | `.set_scale(x, y, z)` | Per-axis scale, applied before rotation |
| `.visible(false)` | `.set_visible(false)` | Hide this node and its descendants |
| `.named("mast")` | `scene.find("mast")` | Retrieve the first matching handle |

`rotate_x`, `rotate_y` and `rotate_z` apply incremental rotations about the object's local axes. They compose normalized quaternions and preserve the stored scale. Read local data with `position()`, `quaternion()`, `scale()`, `visible()` and `color()`. Local visibility stays intact when an ancestor hides the branch. `scene.world_matrix(id)` returns the current composed matrix even for hidden nodes.

Use finite transforms and positive scales. The existing `scene.group`, `scene.cube` and `scene.set_local` APIs accept raw matrices. Editing the rotation or scale of a raw matrix decomposes it once. This requires a nonsingular affine local transform without shear. A position edit preserves the existing linear transform.

## Rendering and ownership

Nodes are append-only and handles belong to their originating scene. `add_to` accepts an existing parent, so cycles cannot be constructed. Passing a handle from another scene panics. Use the separate [world API](world.md) for actors, triggers and despawning entities.

The scene stores one batch per geometry in the order each geometry first appeared. Within a batch, visible instances follow insertion order. Hiding the final instance leaves an empty batch ready for reuse. The original `scene.instances()` view returns only visible boxes. Use `scene.batches()` for all six geometries.

A renderer can compare `scene.revision()` with the pair from its last successful upload. The pair contains a scene identity and mutation count. Static reads reuse the instance buffers. After a mutation, `batch.revision()` identifies affected geometry within that scene. Pose edits update only the affected subtrees, color edits update a single visible slot and visibility changes repack all visible slots. Separate revisions let the renderer reuse unchanged batches through each of these operations. A changed batch can still require a comparison or upload of many instances depending on the renderer.

## Check the renderer boundary

Run `cargo run --release --locked --example scene_check` on a machine with a GPU. The [offscreen check](../examples/scene_check.rs) verifies camera-only updates, one-object movement, hidden batches, switching scenes, invalid inputs and recovery. On capable devices it also reads the actual high- and low-detail draw counts from the GPU.

A separate timing loop rotates one sphere beside 60,000 static boxes at 320 × 192. It checks for one 68-byte instance update on each of 40 measured frames. The P50 and P95 values include host update, encoding and queue submission in microseconds. There is no per-frame wait, and queue backpressure can affect these numbers. The accumulated time in milliseconds includes a final wait for the GPU to finish the sampled work.
