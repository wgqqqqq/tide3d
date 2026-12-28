# Pearl Passage

![A small diver following a path of pearls among swimming fish and coral](atoll.png)

[One Rust game](../examples/atoll.rs) runs in a native window, WebGPU browser or offscreen replay. The six pearls open the stone gate. Hold W to follow the central path. Use WASD or arrows to steer, Shift to sprint, Space to jump and E to restart. Web users can enable sound with the speaker button. Narrow screens have on-screen controls.

```sh
cargo tide run desktop atoll
cargo tide run web atoll
cargo tide bench horizon
```

## How the systems meet

- `Regions::new(8., 4, 2)?.with_terrain(...).with_instances(...)` owns the rebased seafloor and the rocks. The diver starts near one billion units on both axes. The 81 active cells request 25 finer pages. [GPU terrain](terrain.md) selects and draws from the completed pages.
- The [dynamic school](actors.md) contains 10,000 ECS swimmers on scripted paths. Each has a stable slot and a clock on the same five-joint Reef model. The CPU advances movement at 60 Hz. A bounded sphere test on the GPU compacts placements and clocks together before indirect skeletal animation and rendering. This explicit example requires compute and storage support. The fish are spread over a larger area than the viewport.
- The [box solver](playground.md) handles the eight falling chests and three low steps. A separate character controller walks on fixed platforms. Game rules handle pickups and the gate. The seafloor is flat on the playable lane and has decorative hills outside it. The example keeps its finite props and school resident independently of the streamed rock layer.
- A host consumes sound events once per presentation update. The [browser adapter](../examples/web/src/effects.rs) creates short original effects after a user gesture. Native users can feed `SoundMixer` output into their own audio device. The desktop example is silent.

## Replay and package

`cargo tide bench horizon` runs `regions`, `terrain`, `actors`, `playground` and `atoll_check` in release mode. The [native replay](atoll-report.json) covers 315 simulation ticks. It checks six frames with settled terrain transfers, visits multiple regions, crosses the open gate, verifies all five cue types and resets. Its frame checkpoints are correctness checks and exclude presentation timing.

```sh
cargo tide build web
node tools/expedition.mjs --atoll
node tools/atoll.mjs
node tools/expedition.mjs --atoll --offline
```

The [packager](../tools/atoll.mjs) embeds the WebGPU bindings and WASM in `target/web/atoll.html`. The browser checks use the [existing Playwright setup](compare.md). They verify collection, cell change, restart, pointer controls at 390 × 844, non-silent stereo buffers passed to Web Audio, and no further sources after muting. See the [served run](atoll-web.json) and [single-file run](atoll-offline.json). A desktop browser emulates the narrow viewport. Physical phone performance and audio device output have not been measured.
