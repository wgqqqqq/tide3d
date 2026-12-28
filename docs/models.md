# Loading models in an App

Enable the `app` feature to run the same entry point in a native window and a WebGPU canvas. Use `models` alone to embed loading and rendering into an existing host. The [Fish template](../examples/fish.rs) generates a complete project with one GLB. See the [runner](runner.md#standalone-projects) for the commands.

```rust
use tide3d::prelude::*;

fn main() -> AppResult {
    App::launch(async {
        let mut app = App::new();
        app.camera = PerspectiveCamera::new(45., 0.1, 100.).at(0., 0., 11.);
        let left = app.load("assets/reef.glb").await?;
        let right = app.load("assets/reef.glb").await?;
        app.object(left).set_position(-2.8, 0., 0.);
        app.object(right).set_position(2.8, 0., 0.);
        if let Some(body) = app.model_material(left, 0) {
            app.material(body).roughness = 0.24;
        }
        app.run(move |app, time| {
            app.object(left).set_rotation(0., 0.4 * time.elapsed.sin(), 0.);
        })
    })
}
```

## Source and lifetime

- `App::launch` runs setup on the native host thread. File reads and GLB decode run on a worker. The browser schedules the setup future, fetches the GLB and decodes it on the browser thread. A native setup error is returned to `main`. Browser errors appear in `#error`, `canvas[data-error]` and the console.
- Native paths are relative to the current working directory. Browser paths are relative to the page, with the browser's usual origin rules. The generated development server copies supported files from `assets/` during packaging. See [standalone projects](runner.md#standalone-projects) for naming and refresh behavior.
- For embedded bytes use `let fish = app.load_bytes("reef", include_bytes!("../assets/reef.glb"))?;` in `src/main.rs`. This call decodes synchronously. Both APIs use the exact same string key space. Reusing a key places another instance of the first decoded asset, even if different bytes are supplied. A failed decode leaves no cache entry, so the same key can be retried.
- The app owns the immutable decoded mesh data for its lifetime. Each placement adds one group to the append-only scene. Hiding a root removes its contribution from the draw list. Replacing `app.scene` drops the old placements from the current view. The materials and decoded data remain available for reuse. `app.model_stats()` counts assets, distinct primitives, placements and cache hits.
- The loader accepts the [supported GLB subset](assets.md), including embedded PNG and 8-bit RGB/grayscale JPEG base color maps. The file size limit is 128 MiB. Browsers check a declared response length before reading when available and verify the actual byte count before decoding. Downloads without a known length can allocate the response before this check.

## Rendering

The loader snapshots the initial pose, including deformation at time zero, and releases the skeleton and animation tracks. Use the [Reef viewer](skinning.md) for skeletal animation or the [versioned resource API](resources.md) for live replacement. The high-level loader has no automatic watcher.

Each GLB primitive forms one batch, regardless of the number of placements. Its mesh transform is composed with the root's world transform. The primitive uses its original detail level and participates in GPU frustum culling, visibility reuse and the same depth pass as built-in shapes. Changing a root rebuilds the placement transforms for loaded assets in the current scene. The compact per-slot change journal is specific to built-in shape batches.

`app.model_material(node, primitive)` returns a shared [material](lighting.md) for an existing zero-based primitive index. Equal shading factors in one asset share a palette slot. Each primitive still binds its own base color texture. Changes to the slot affect all its users. A palette overflow rejects a new asset before placing any nodes. The GPU validates texture and buffer sizes on first upload.

## Verification

Run `cargo run --release --locked --features models --example model_check`. This check compares direct and indirect pixels, moves and hides roots, modifies a shared material, places an opaque plane in front of and behind the model and switches scenes. The [Lagoon browser check](../tools/lagoon-smoke.mjs) verifies that three loads cause one browser request and two cache hits.
