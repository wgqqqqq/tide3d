# Sun Cell Trail

![The robot facing the camera at the start of the trail, with gold cells leading across the bridge](expedition.png)

Guide the orange robot across a wooden bridge, collect six golden cells and walk through the forest gate. Each pickup lights one panel on the arch. The last one removes the barrier and its collider. The [game](../examples/expedition.rs) builds the whole scene from primitives without a network download.

```sh
cargo tide run desktop expedition
cargo tide run web expedition
```

The [Web version](../examples/web/expedition.html) shows progress, restart and narrow-screen controls. The game decides when the player crosses the gate. The browser receives a small update only when progress changes. After `cargo tide build web`, run `node tools/expedition.mjs` with [Playwright and Chrome](compare.md) to check collection, crossing, reset and pointer controls. The [Chrome run](expedition-web.json) used WebGPU with 3,895 instances at startup. The 390 × 844 viewport was simulated on desktop.

For a smaller starting point, use `cargo tide new ../my-trail --example game`. The [starter](../examples/starter.rs) needs only one fixed-step closure.

Move with WASD or the arrow keys. Hold Shift to sprint, tap Space to jump and press E to restart. Holding W follows the center of the trail. Jumping animates the character vertically. The [world](world.md) checks movement, collisions and trigger crossings in the XZ plane, so the railings still block a jump.

## How the pieces fit

`build()` returns an `App` and an `Expedition`. The desktop entry point hands them to `app.run_game(game)`. An embedded host or test can drive the same callbacks with `GameLoop::new(game)` and `advance(&mut app, time)`.

- Every simulation tick, [Character](gameplay.md) reads `app.input`, sweeps the pilot against obstacles and reports newly entered triggers. A [Schedule](ecs.md) updates the 24 flying creatures using the same world and entity handles. This small batch fits on one thread.
- Once per frame, the game copies positions to scene nodes, animates the robot, updates the lamps and follows the pilot with a perspective camera. The sun casts directional shadows.
- The playfield uses local simulation coordinates. [FloatingOrigin](paging.md) places it at X and Z of one billion world units. Each time the pilot enters another 8×8 cell, the scene and camera shift together. A fixed pool of 49 instanced terrain nodes holds 3,136 blocks. Crossing a single edge recycles one strip of seven nodes. The other 42 retain their instance data. Trees, the bridge and gate stay resident for this short trail.

## Repeat the run

```sh
# Simulate without a window or GPU.
cargo test --locked --features app --example expedition
# Capture five frames on a real GPU.
cargo run --release --locked --features app --example expedition_check
# Run the engine suite.
cargo tide bench engine
```

The [offscreen replay](../examples/expedition_check.rs) holds Forward and Sprint for 222 ticks at 60 Hz, tapping Jump on tick 88. It writes 1280×720 images to `target/expedition/{000,060,105,185,222}.png` and prints a JSON summary. It checks that the pilot crosses cell boundaries, jumps and clears the gate after all six pickups. The simulation test also restarts the trail and walks into a rock.

With geometry LOD held constant, the replay compares every pixel of each direct and GPU-driven frame. At tick 105 it also switches shadows off and checks that the image changes. The [Apple M4 replay](expedition-report.json) crossed three cell boundaries. All five GPU-driven frames used the instanced path and matched the direct path pixel for pixel. Switching shadows off changed 152,643 pixels in the jump frame. This check covers those views on one adapter and does not measure interactive frame rate.
