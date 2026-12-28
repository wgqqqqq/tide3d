# Aurora Gate

[One Rust game](../examples/aurora.rs) connects a multi-clip robot, a procedurally generated indexed gate, a prefiltered sky and a shared HDR pass. The robot and gate are original assets. [Scout's generator](../crates/tide3d-gltf/tests/data/scout.py) builds the GLB without an asset download. The game requires compute skinning and a WebGPU-class device.

```sh
cargo tide run desktop aurora
cargo tide run web aurora
cargo tide build ios aurora
cargo tide build android aurora
cargo tide bench aurora
```

Collect six crystals and walk through the brass gate. WASD or arrow keys steer, Shift sprints, Space waves, and E restarts. The web HUD has pointer controls on narrow screens. In the native [mobile host](mobile.md), drag on the left to steer, extend the drag to sprint, tap the lower right to wave or tap the upper right to restart.

![Aurora Gate on WebGPU](aurora.png)

### Use the same APIs in your scene

```rust
use tide3d::prelude::*;

let mut app = App::new();
app.post = PostProcess::aces().bloom(0.4);
let gate = app.load_bytes("gate", gate_glb)?;
app.virtualize(gate)?;
let hero = app.load_character("scout.glb").await?;
app.play(hero, "Walk", 0.2)?;
app.run(move |app, time| {
    app.object(hero).set_position(0., 0., -time.elapsed);
})
```

The snippet assumes your own static `gate_glb` bytes and a skinned GLB with a Walk animation. The bundled example uses `app.add_mesh` and `app.add_character` to keep all assets offline. The renderer owns the page budget and render graph. The game handles fixed input and animation choices, then applies poses to ordinary scene nodes. `app.run` and `GameLoop` advance the animation clock automatically. An embedded host can use [GameHost](platform.md) to handle input, focus and surface loss.

### Reproduce

`cargo tide bench aurora` runs [virtual geometry](virtual-geometry.md), [modern rendering](modern.md), [characters](characters.md), [host input](platform.md) and the [combined replay](../examples/aurora_check.rs). The replay checks the three shadow layers, one actor, four post draws, a 64 KiB transfer limit, pause and resume, every pickup, the gate and restart. It saves selected frames under `target/aurora/`. The [record](aurora-report.json) counts rendered frames. Simulation ticks between the sampled frames can run without drawing.

For an offline WebGPU build and an automated browser replay, use the [browser prerequisites](../README.md#browser) and run the following from the repository root.

```sh
cargo tide build web
node tools/atoll.mjs --aurora
node tools/expedition.mjs --aurora --offline
```

Open `target/web/aurora.html` in a browser that exposes WebGPU for local files. It embeds the JS and WASM. To serve it over loopback instead, run `cargo tide serve aurora` and open the printed URL. No game assets are fetched from external services.
