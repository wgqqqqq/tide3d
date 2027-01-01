# Tide3D

Write a game once in JavaScript or TypeScript with familiar three.js objects. Tide3D runs the same game bundle on native desktop, iOS and Android hosts with QuickJS and on the web with browser JavaScript. Rust runs physics and renders with wgpu. Agents and developers use the same SDK. You can also write a game entirely in Rust.

[Architecture RFC v1](docs/architecture-rfc-v1.zh-CN.md) · [中文快速开始](docs/zh-CN.md) · [Roadmap](docs/roadmap.md) · [Scene graph](crates/tide3d-core/src/lib.rs) · [Renderer](src/render.rs)

## Render your first frame

From this checkout, use stable Rust, Node 22.15+, npm and curl. On macOS with Metal, run

```sh
cargo tide starter
```

The command installs the locked scene tools if absent, fetches the required [pinned three.js files](tools/three/native/three.lock.json), checks their SHA-256 digests and renders the [game template](tools/three/native/starter.js) to a PNG without opening a window. The first run compiles Rust. Subsequent runs reuse the cache. Use `cargo tide starter --host web` for headless WebGPU with the [Web prerequisites](tools/three/native/README.md#开始). Use `--json` for the full report. A second source checkout is optional.

## Write one game for four hosts

Follow the [host setup](tools/three/native/README.md#开始), then create a local project. Use `--lang js` for JavaScript.

```sh
cargo tide new ../my-game --lang ts
cd ../my-game
npm run play -- --platform desktop
```

Edit `main.ts` and change the platform to `ios`, `android` or `web`. The mobile commands use a booted iOS simulator or Android arm64 emulator. To try [Night Watch](examples/night-watch/main.ts) directly from the engine root, run `cargo tide play examples/night-watch/main.ts --platform desktop`. Collect three lights and approach the keeper. Use arrow keys and E, or drag on the left and tap on the right. See the [host and gameplay guide](docs/gameplay-foundations.zh-CN.md).

## Measure simulation and rendering separately

[Tide Harbor](examples/tide-harbor/README.md) runs 480 named deliveries and 9,520 workers among 380 buildings. Pick a truck, divert it, and follow its delivery across districts and through a saved game. Repel raids and light the east lighthouse when the oil arrives. Play with `cargo tide play examples/tide-harbor/main.ts --platform desktop` or use the [touch controls](docs/beta-3.zh-CN.md) on mobile and Web.

Run `node tools/three/reference/beta2-flagship-harbor.mjs --logic` for the [QuickJS and browser simulations](docs/beta-2.zh-CN.md). Omit `--logic` to verify streaming, ten occlusion captures and a 50-scan patrol on Metal and Chrome WebGPU. The [four-way benchmark and mobile runs](docs/beta-4.zh-CN.md) report simulation, submission and presentation separately.

[Last Oil](examples/last-oil/README.md) is a three-minute harbor defense mission. Block both bridges, save while the tanker is waiting, and resume on the other shore. The [R54 report](docs/alpha-2-rendering-54.zh-CN.md) tracks 1,000 additional market workers across 10,800 frames on WebGPU and Metal, including a separate cross-process replay. It compares [explicit matrix copies and native instance bindings](packages/engine/NETWORK.md) at the same density. The SDK provides [asynchronous cell streaming](packages/engine/WORLD-PARTITION.md) and [versioned world checkpoints](packages/engine/WORLD-SAVE.md).

The [R65 report](docs/alpha-2-rendering-65.zh-CN.md) compares native batch preparation, in-place instance updates and four WebGPU submission schedules. Updating the first and last of 4,096 instances removed a 278,528-byte CPU copy while preserving two GPU writes totaling 136 bytes. On an Apple M4, the Metal main camera took 0.478 ms per frame, up from 0.449 ms. Median headless throughput fell 3.1% on Metal and rose 0.2% on WebGPU. [Frame measurements](docs/rendering-65/frames.png) and [Last Oil replay results](docs/rendering-65/oil.json) are available for both hosts.

The [R64 report](docs/alpha-2-rendering-64.zh-CN.md) measures persistent draw commands, native filter replay and grouped WebGPU submission. Orbit Foundry kept all five passes. WebGPU submissions fell from 965 to 483 across 482 frames. Metal camera preparation still needs work. The measured camera pass grew from 0.453 to 0.464 ms. Release throughput rose 6.9% on Metal and fell 1.5% on WebGPU in the headless tests. Both games kept their TypeScript unchanged.

The [R63 report](docs/alpha-2-rendering-63.zh-CN.md) separates native drawing calls from instrumentation in Orbit Foundry. Persistent draw slots, batched HUD matrices and a single statistics read reduced instrumented QuickJS-to-Rust calls from 53.48 to 44.47 per frame with stage timers enabled, or 22.47 by default. The Metal preparation gap grew from 0.847 to 0.889 ms. Both games kept their TypeScript unchanged. To inspect per-pass CPU timings, set `renderer.info.measureTimings = true`.

The [R62 report](docs/alpha-2-rendering-62.zh-CN.md) compares Orbit Foundry with and without incremental color classification, native pass and particle preparation, and grouped WebGPU presentation. Six-run medians at 640×400 on an Apple M4 rose from 660 to 799 offscreen frames/s on Metal and from 888 to 906 on WebGPU. Web results overlap. The report includes a separate queue experiment and cross-process save checks for Last Oil.

The [R61 report](docs/alpha-2-rendering-61.zh-CN.md) tracks the same Orbit Foundry workload across two builds on an Apple M4. Persistent draw indexing, native view preparation and smaller HUD uploads took the six-run median from 572 to 658 offscreen frames/s on Metal at 640×400. WebGPU fell from 847 to 824. Both games kept their TypeScript unchanged. The report separates full-game throughput from CPU replay timings and lists the remaining camera costs.

The [R60 report](docs/alpha-2-rendering-60.zh-CN.md) measures the same five-render Orbit Foundry frame with sparse material updates, persistent shader bindings and grouped WebGPU submissions. On an Apple M4 the regular builds reached six-run medians of 572 offscreen frames/s on Metal and 823 on WebGPU at 640×400. The native CPU gap between appearance replay and prepared draw replay fell from 1.316 to 1.119 ms in this comparison. The report includes run ranges, remaining costs and the separate diagnostic Web throughput regression.

The [R59 report](docs/alpha-2-rendering-59.zh-CN.md) separates game logic, scene preparation and Rust draw replay on the same renderer. The headless driver now honors the game's Bloom chain. With all five renders enabled, Orbit Foundry went from 422 to 523 offscreen frames/s on Metal and from 821 to 785 on WebGPU. Both use the same game code. The older Orbit numbers below cover direct rendering only.

The [R58 report](docs/alpha-2-rendering-58.zh-CN.md) compares one, two and three outstanding frames on both hosts. Metal led the short Last Oil opening at depth three but trailed WebGPU by 9.2% across two complete 10,800-frame replays. Run `node tools/three/reference/world-pipeline.mjs` for the two-game sweep. It checks per-frame draw counts, final images and gameplay checkpoints against serial runs. Native binding timings cover synchronous host calls inside QuickJS, including conversions. Offscreen throughput includes draining the queue and excludes display presentation.

The [R57 report](docs/alpha-2-rendering-57.zh-CN.md) breaks down native and Web frame times for the same two games. It tracks JS bridge payloads separately from GPU writes and measures the primary Metal color pass in a diagnostic build. Run the [profiling harness](tools/three/reference/world-profile.mjs) with `paced`, `continuous` or `trace` to reproduce the comparison.

The [R56 measurements](docs/alpha-2-rendering-56.zh-CN.md) cover two unchanged games on headless WebGPU and Metal. Rust checks visibility and winding before reusing stable draw groups. Median offscreen frame completion time on Metal fell by 4.5% and 14.2% in continuous runs. WebGPU was still faster in both games.

The [R55 comparison](docs/alpha-2-rendering-55.zh-CN.md) replays the unchanged mission with persistent Rust draw groups. It separates CPU preparation, bytes crossing the bridge and time to GPU queue completion. [Orbit Foundry](examples/orbit-foundry/README.md) is an independent TypeScript game built with the public SDK. Deliver three cores under a deadline and choose between repairing the furnace and risking a collision during a power failure.

[Lantern Harbor](examples/lantern-harbor/README.md) lets you follow any of 100 moving people and vehicles, switch between districts and stop or divert a delivery by closing bridges. The [R52 report](docs/alpha-2-rendering-52.zh-CN.md) covers [world partitioning](packages/engine/WORLD-PARTITION.md), static HLOD, traffic across unloaded districts and renderer resource lifetimes. The [R51 report](docs/alpha-2-rendering-51.zh-CN.md) covers stable identities, incremental scene updates and pipeline warmup. See the [R50 delivery baseline](docs/alpha-2-rendering-50.zh-CN.md) and the [roadmap to 1.0](docs/engine-plan.zh-CN.md).

[LUMEN](examples/lumen/README.md) renders three procedural scenes through three.js WebGL 2, Tide3D WebGPU and native Metal. The [headless comparison](tools/compare/lumen/README.md) generates an offline split view, frame completion timings and system GPU energy measurements. The [R49 report](docs/alpha-2-rendering-49.zh-CN.md) checks picking against rendered poses, measures automatic draw grouping and follows a 540-step game replay on both Tide3D hosts. See the [R49 scorecard](docs/rendering-49/LUMEN-comparison.png) and [TransformBatch API](packages/three/README.md#animate-instances-in-rust). The [R48 report](docs/alpha-2-rendering-48.zh-CN.md) compares JS and Rust transform producers on the same build and tracks geometry reuse on scene re-entry. The [R47 report](docs/alpha-2-rendering-47.zh-CN.md) adds repeated scene switches and a [separate workload with 5,000 animated instances](examples/kinetic/README.md). See [the R46 results](docs/alpha-2-rendering-46.zh-CN.md) for a breakdown of the iridescent glass scene.

[RoadNetwork and NetworkFlow](packages/engine/NETWORK.md) handle junctions, closures and moving agents. With `new NetworkFlow(roads, { agents, regions }).bind(cars)`, Rust updates an instanced mesh without sending per-agent matrices through JavaScript. The simulation keeps running in regions outside the view. [Pocket City](examples/nsh-city/README.md) embeds the same traffic scenario in an NSH GPU view and a three.js WebView. See the [10k and 100k comparison](docs/alpha-2-parallel.zh-CN.md) for CPU cost, instance traffic, rendering paths and callback rates. For independent visual motion, [GpuFlow](examples/gpu-flow/README.md) advances instances on the GPU from a seed buffer and a fixed-step clock.

[GpuKernel](packages/engine/GPU-KERNEL.md) keeps state on the GPU. Run an independent WGSL computation with `renderer.compute(kernel)` or bind it to an ordinary `InstancedMesh`. Hidden objects keep advancing on requested steps. Use `renderer.flushSimulation(scene)` to submit pending work without a camera. See the [WebGPU and Metal regression results](docs/alpha-2-generality.zh-CN.md). Try the [spiral of stars](examples/instance-kernel/main.ts) or use the optional [lane component](packages/engine/GPU-NETWORK.md). The [matched traffic comparison](docs/alpha-2-kernel.zh-CN.md) records callback cost, uploads and readbacks separately.

## Race Solara GP or run Parcel Depot

[Solara GP](examples/solara) and [Parcel Depot](examples/warehouse) use the same [Rust movement system](packages/engine/FLOW.md). Press Enter to start. In the race, steer with A/D and press C to close or reopen a lane. In the depot, close a service aisle with Space, follow a robot with C and switch fleet size with B.

```sh
cargo tide play examples/solara/main.ts --platform desktop
cargo tide play examples/warehouse/main.ts --platform web
```

Swap the platforms to play either game on both hosts. See the [side-by-side three.js comparison](docs/alpha-2-mobility.zh-CN.md) for the paired captures and replay commands.

## Play Rift Rush

Race through three sectors in 60 seconds. Collect at least six cores and keep your craft intact. Press G to start or pause, A/D to change lanes, E to shield, P to save during the race and R to restart. Run `cargo tide play examples/rift-rush/main.ts --platform desktop` or use `--platform web`.

Compare the [Tide3D game](examples/rift-rush) with an [independent three.js entry](tools/three/reference/rift/vanilla). The [trial and reproduction guide](docs/alpha-2-rift.zh-CN.md) covers Chrome, WKWebView and native Metal, including full races and cold save recovery.

## Play Cape Relay

Run `cargo tide play examples/relay-station/one.ts --platform desktop` or use `--platform web`. Hold D to reach the console, tap E to power the beacon and press P to save. Restart the game to resume or press R to reset. Compare [three independent scripts](examples/relay-station) on the same stage in the [WebGPU and Metal trial](docs/alpha-2-relay.zh-CN.md).

## Play Polar Greenhouse

Keep a greenhouse warm for three minutes while a drone moves batteries between machines. Start the [Tide3D game](examples/polar-greenhouse) with `cargo tide play examples/polar-greenhouse/main.ts --platform desktop` or use `--platform web`. The [independent three.js game](tools/three/reference/polar/vanilla) has its own controls and art. See the [blind trial](docs/alpha-2-polar.zh-CN.md) for the shared brief, the maintenance change and the Web and macOS checks.

## Play Dusk Gallery

Run `cargo tide play examples/dusk-gallery/main.ts --platform web` or change the platform to `macos`. Collect the key, light the moon seal after dark and walk through the brass gate. See the [controls and replay](examples/dusk-gallery/README.md) and the [independent three.js baseline](tools/three/reference/dusk-vanilla/main.ts).

## Play Emberwatch

Run `cargo tide play examples/emberwatch/main.ts --platform web` or switch to `macos`. Hold W and E to gather supplies. Select a hearth with 1 or a lantern with 2, then press F to build. Place a hearth and two lanterns before nightfall. Stay close and hold Space to defend the camp through six waves. See the [game guide](examples/emberwatch/README.md), [building API](packages/engine/BUILDING.md) and [dual-host checks](docs/alpha-2-frontier.zh-CN.md).

Try [Twin Tide](examples/barrier-lab/README.md) to send a courier across two bridges. Both a GLB gate and a procedural gate use [one barrier binding](packages/engine/SCENES.md) to update collision and [grid navigation](packages/engine/NAVIGATION.md). Run `node tools/three/reference/labs.mjs all 12` for the two focused checks. The [game editing trial](docs/alpha-2-lifecycle.zh-CN.md) covers damaged structures, unloading, saves and repairs.

## Play Bellbee

Run `cargo tide play examples/bellbee/main.ts --platform web` or use `macos`. Fly between lily pads with the arrows, then press Space to open nearby buds and close flowers that have already bloomed. Solve three ponds with a limited number of rings. Use Z to undo and R to retry. The [game](examples/bellbee/README.md) was written from public SDK guides and declarations. The [dual-host check](tools/three/reference/bellbee.mjs) exercises both winning and losing routes.

## Try a feature in isolation

Run `cargo tide play examples/clearance-lab/main.ts --platform web` or switch to `macos`. Compare [ray and sphere queries](examples/clearance-lab/README.md), [scene loading and unloading](examples/scene-lab/README.md), [input recovery](examples/input-lab/README.md) and [Frog Pond](examples/pond-lab/README.md). The [capability inventory](docs/capabilities.zh-CN.md) links to focused checks and records what still needs a full game.

The second batch covers [filtered area queries](examples/overlap-lab/README.md), [layered animation and bone attachments](examples/motion-lab/README.md), [lighting and particles](examples/light-lab/README.md) and [scene preloading](examples/stream-lab/README.md). Run `node tools/three/reference/labs.mjs all 10` after building both hosts.

## Play Skybreak

Run `cargo tide play examples/skybreak/main.ts --platform web` or switch to `macos`. In [Skybreak](examples/skybreak/README.md), steer a skinned pilot up a bridge, ride a shuttle, jump a barricade and break the Archon's shield. Use WASD to move, hold F to fire, tap Q to dodge and Space to jump. Drag to turn, hold L to track a target or press E to recenter. Touch controls work simultaneously.

The same TypeScript entry uses [scene layouts](packages/engine/SCENES.md), [character animation](packages/engine/ANIMATION.md), a [third-person camera](packages/engine/THIRD-PERSON.md) and [fixed-step combat](packages/engine/COMBAT.md). [Web and macOS checks](docs/alpha-2-skybreak-2.zh-CN.md) cover a full run and restart.

The [character API](packages/engine/PHYSICS.md) uses a Rust capsule controller. [Input and level resources](packages/engine/CONTROLS.md), [PBR lighting](packages/three/PBR.md) and [Rapier evaluation](docs/rapier-evaluation.zh-CN.md) describe the current scope and limits.

## Try the jumping game, physics and surfaces

Run `cargo tide play examples/puddle-pilot/main.ts --platform web` or switch to `macos`. [Puddle Pilot](examples/puddle-pilot/README.md) is a seven-jump game written from the public SDK guides. Aim with the arrows and press Space to leap. The [input replay](examples/puddle-pilot/perfect.json) covers a perfect run.

Use [Ramp Yard](examples/ramp-yard/main.ts) to drive and jump across an incline with surface queries and positional audio. [Forge Lab](examples/forge-lab/main.ts) shows the same copper rotor with progressively more material detail. Press Space to pause the light. See the [host checks](docs/alpha-2-pilot.zh-CN.md).

## Explore the RPG and two-level samples

[**Beacon Isles**](examples/beacon-isles/README.md) is a small open-world RPG written in TypeScript. Meet [the harbor guard](examples/beacon-isles/guard.ts), take her optional quest and press F to assist in combat. After claiming the medal, press B to shop, 1 to buy a staff, I then 1 to equip it, and X to close the bag. Join [a tank and healer](examples/beacon-isles/campaign.ts) at the western grove. Equip the dropped ring with I, 3 and X. Report at the port with E to choose between hunting the thunderbird and escorting a fledgling. Open the skill tree with K, learn the first tier and choose one upgrade. Collect the wind seals in either order, open the bridge and escort a courier to the lighthouse. Run `cargo tide play examples/beacon-isles/main.ts --platform web` or change `web` to `macos`. Press Space to start, WASD to move, E to interact and Q for the map.

[**Tide Vault**](examples/tide-vault/main.ts) loads an animated GLB diver, opens a physical gate, switches islands and saves progress. Run `cargo tide play examples/tide-vault/main.ts --platform desktop`. Move with arrows, press Space to jump and E to interact. Use the left side to drag and the right side to jump or interact on touchscreens.

The [comparison guide](docs/tide-vault.zh-CN.md) separates the original sample, a three.js WebGL renderer control, Android WebView and three independent source projects. Native performance is measured per workload.

## Run the Alpha-1 regression

[Beacon Run](examples/alpha-1/main.ts) uses the same Three objects for rendering, gameplay and inspection. With the [Agent prerequisites](docs/runner.md#agent-cli--alpha-1) installed, run the game or repeat the [Alpha-1 checks](docs/alpha-1.zh-CN.md).

```sh
cargo tide play
cargo tide simulate --headless --input examples/alpha-1/replay.json --json
cargo tide verify alpha-1
```

The local WebGPU page uses the arrow keys and space. The logic command runs QuickJS without a GPU on macOS. Verification runs macOS and Web, compares HUD and game state, exercises an invalid material and writes separate runs for the fault and the fix.

## Independent Rust engine

Build a complete scene and its behavior in Rust, with no JS engine in the native binary. Compose reusable subtrees with `Object::group().with_children([...])`. The optional compatibility SDK lets existing JS/TS programs drive the same Rust renderer. [Design history](docs/architecture-direction.zh-CN.md) · [Application and frozen-view checks](tools/campus/runtime.md).

## Use JavaScript or TypeScript

The [cross-platform JS runner](tools/three/native/README.md) packages a three.js r188 scene once for macOS, iOS, Android and the web. QuickJS executes the bundle on native hosts. A shared Rust renderer submits to Metal, Vulkan or WebGPU. Keep `import * as THREE from 'three'`, `new THREE.WebGLRenderer()` and the original scene code for the supported subset. The [browser package](packages/three/README.md) also works independently with import maps or Vite.

With the toolchains described in the runner guide, try the same TypeScript entry on desktop and web.

```sh
npm ci --prefix tools/three/native
node tools/three/native/run.mjs macos tools/three/starter/main.ts
node tools/three/native/run.mjs web tools/three/starter/main.ts
```

[Coastal Post](tools/campus/README.md) uses one TypeScript game to compare stock three.js r180 and r188 with four Tide3D hosts. Its [static API audit](tools/campus/audit.md) inventories a separate TypeScript project without executing the application.

## Start with one cube

From this checkout, run `cargo tide run desktop hello` with stable Rust. The [entire program](examples/hello.rs) uses a default camera, lighting and frame loop.

```rust
use tide3d::prelude::*;

fn main() -> AppResult {
    let mut app = App::new();
    let cube = app.add(Object::cube(0xff8844));
    app.run(move |app, time| {
        app.object(cube).rotate_y(time.delta);
    })
}
```

To make your own app, run `cargo tide new ../my-game`. Edit `../my-game/src/main.rs` and run `cargo run --release` inside the new directory. After [browser setup](#browser), run `cargo tide web ../my-game` from the engine checkout to preview the same source in a browser. The generated project depends on the current checkout by path.

Use `app.show()` for a static scene. For animation, `time.delta` is in seconds. Add objects with `app.add`, use `app.add_to` to build a hierarchy and keep each returned handle to change the object later. See the [object API](docs/objects.md) and [built-in geometries](docs/geometry.md).

[Automatic rendering](docs/driven.md#automatic-selection) is on by default. Small scenes can use direct draws, while larger scenes can use GPU visibility and indirect draws. You can request either path for profiling with `app.set_render_mode(RenderMode::Direct)` or `app.set_render_mode(RenderMode::GpuDriven)`.

## Run a game or animate a crowd

[**Alpine Relay**](examples/relay.rs) shares the [streaming forest road](docs/complex.md) with the four-host benchmark. Run `cargo tide run desktop relay` or `cargo tide run web relay`. Tap W to start, steer with A/D, brake with S and collect twelve gold diamonds over 1.2 km. Enter resets the course. The browser includes touch controls and a [single-file offline build](docs/complex.md#drive-the-same-road).

[**Aurora Gate**](docs/aurora.md) connects a skinned robot, streamed geometry and HDR in a single Rust game. Run `cargo tide run desktop aurora` or `cargo tide run web aurora`. Hold W to collect all six crystals, Shift to sprint, Space to wave and E to restart. Build the same game with `cargo tide build ios aurora` or `cargo tide build android aurora`. Check all four subsystems and the replay with `cargo tide bench aurora`.

![Scout waving at the Aurora Gate on WebGPU](docs/aurora.png)

[Virtual geometry](docs/virtual-geometry.md) · [HDR, environment lighting and shadows](docs/modern.md) · [Characters](docs/characters.md) · [Embedded hosts](docs/platform.md)

[**Pearl Passage**](docs/atoll.md) uses paged terrain, a moving school of 10,000 animated fish, physics and optional Web Audio. Run `cargo tide run desktop atoll` or `cargo tide run web atoll`. Press W to follow the path, Shift to sprint, Space to jump and E to restart. Use `cargo tide bench horizon` to replay the four systems and the game on a compute-capable GPU.

[Hierarchical terrain](docs/terrain.md) · [Region ownership](docs/regions.md) · [Dynamic actors](docs/actors.md) · [Physics and effects](docs/playground.md)

[Sun Cell Trail](docs/expedition.md) uses the same Rust world and renderer on desktop and WebGPU. Move with WASD, sprint with Shift and jump with Space to collect six cells and open the gate.

```sh
cargo tide run desktop expedition
cargo tide run web expedition
cargo tide new ../my-trail --example game
```

The [small game template](examples/starter.rs) uses `app.run_fixed` for input and movement in one closure. Use `app.run_game` for separate simulation and presentation callbacks. Run `cargo tide bench engine` to check the [ECS and jobs](docs/ecs.md), [gameplay](docs/gameplay.md), [GPU geometry pages](docs/paging.md), and [render pipeline](docs/pipeline.md).

`cargo tide run desktop frontier` follows a fixed-step pilot over streamed terrain. `cargo tide run desktop school` plays independent clocks on a shared skeleton. Run `cargo tide bench runtime` to exercise both subsystems, meshlet selection and occlusion on the bundled models.

[Runtime and render graph](docs/runtime.md) · [GPU crowds](docs/crowd.md) · [Streaming](docs/streaming.md) · [Meshlets](docs/meshlets.md) · [研发计划](docs/engine-plan.zh-CN.md)

## Compare a scene to three.js

The [official example runner](tools/three/official/README.md) compares 64 unchanged r188 scene modules on stock three.js (48 WebGL 2 and 16 WebGPU), Tide3D WebGPU and native macOS Metal. The regression runner defaults to headless Chromium and offscreen QuickJS with no desktop windows. The offline dashboard includes same-host comparisons between builds, reference effect masks, region zoom, RGB difference maps, interaction checks and controls for physical materials, transmission, depth of field and screen-space reflections. See [R45 results and known differences](docs/alpha-2-rendering-45.zh-CN.md). [Nightport Island Trade](examples/nightport-trade/README.md) adds autonomous merchants and three ships through [level.trade](packages/engine/TRADE.md). Its [paired replay](tools/three/reference/trade/README.md) covers inventory, reserved cargo, cash and save recovery on both hosts. [Nightport Dispatch](examples/nightport-dispatch/README.md) uses the [logistics API](packages/engine/LOGISTICS.md) to let two factories compete for one ship. Its [paired replay](tools/three/reference/dispatch/README.md) checks worker reassignment, deliveries and saving mid-voyage.

Run `cargo tide compare` with a [pinned three.js checkout and the Web tools](docs/compare.md). Scrub both implementations together, inspect the Rust and JavaScript, and paint individual instances with the mouse. Run `cargo tide bench examples` with Playwright and Chrome to populate the table and difference views. The runner isolates each engine in a fresh page. Open `target/compare-results/advanced.html` offline to slide between matching frames, inspect amplified differences and read both implementations.

The [complex workload suite](docs/complex.md) replays Intel Sponza, 10,000 animated characters and a streaming forest road on four hosts. After preparing the assets, run `node tools/compare/complex.mjs "$UDID" "$serial"`. The [device collector](docs/devices.md) keeps simulator results separate from physical device measurements.

Replay the [three larger scenes on four platforms](docs/compare.md#four-platform-replay) to check iOS and Android simulators against macOS and WebGPU. The offline report pairs fixed-frame images with batch throughput and CPU submission times.

![Surface sampling and animated flowers in Chrome](docs/compare.png)

| Suite | What it checks |
| --- | --- |
| [three.js examples](docs/compare.md) | Six ports including 2,000 growing flowers, a 4,010-object render bundle and 50 PBR materials under moving lights. Compares source size, CPU submission, queue completion on WebGPU, memory snapshots and RGB differences. |
| [Khronos glTF](docs/khronos.md) | 16 pinned GLBs with explicit expected results, including rejected features. |
| [Intel Sponza](docs/architecture.md) | 3.75 million original triangles with simplified opaque materials. Nine views compare direct draws, two GPU frustum paths and current-frame Hi-Z. |

## Build a scene with models, lights and a million particles

![Lagoon running in Chrome with WebGPU](docs/lagoon.png)

Run `cargo tide run desktop lagoon` or, after [browser setup](#browser), `cargo tide run web lagoon --port 8045`. Open [Lagoon](http://127.0.0.1:8045/lagoon.html). Drag to turn the camera, pause with Space and change the material or lighting. The readout shows how many batches reuse their visibility lists. Three fish share one decoded GLB, five primitive meshes and two base color maps. One million quads and a hundred spheres form the surrounding water.

To build your own version with a smaller scene, run these from the checkout.

```sh
cargo tide new ../my-reef --example fish
(cd ../my-reef && cargo run --release)
cargo tide web ../my-reef --port 0
```

The generated program loads `assets/reef.glb` using the same code on desktop and WebGPU.

```rust
use tide3d::prelude::*;

fn main() -> AppResult {
    App::launch(async {
        let mut app = App::new();
        app.camera = PerspectiveCamera::new(42., 0.1, 100.).at(0., 0.3, 8.);
        app.add_light(SunLight::new(0xffeed5, 3.).from(-2., 3., 4.))?;
        let fish = app.load("assets/reef.glb").await?;
        app.run(move |app, time| {
            app.object(fish).set_rotation(0., 0.45 * time.elapsed.sin(), 0.);
        })
    })
}
```

[Model loading](docs/models.md) · [Materials and lighting](docs/lighting.md) · [Million-instance tests](docs/million.md)

For many copies of the same primitive, generate compact transforms with one node. The following example changes two records without comparing the other 999,998 on a current view.

```rust
let bronze = app.add_material(StandardMaterial::new().metallic(0.78).roughness(0.32));
let grid = app.add_instances(Geometry::Plane, 1_000_000, |i| {
    Instance::new(0xdf9b65).material(bronze)
        .at((i % 1000) as f32 - 500., (i / 1000) as f32 - 500., 0.)
});
app.instanced(grid).set_color_at(0, 0xff8844).set_color_at(999_999, 0x66ccff);
```

Run `cargo tide bench million` for the visibility scan comparison and a separate end-to-end scene editing test. Both emit JSON. The fully visible test draws one million small planes with two levels of detail. Costs depend on geometry, screen coverage, shading and hardware.

## Inspect 65,536 objects

![Orbit in Chrome with WebGPU](docs/orbit.png)

Run `cargo tide run web orbit --port 8043` and open [Orbit](http://127.0.0.1:8043/orbit.html). Drag to orbit and scroll to zoom. Compare direct drawing, GPU culling at full detail and automatic detail selection. The panel samples GPU counts asynchronously. Open **查看代码** to copy the Rust programs. The [desktop version](examples/orbit.rs) runs with `cargo tide run desktop orbit`.

The [perspective renderer](docs/driven.md) uses indexed indirect draws on compatible hardware. It batches by shape, retains source instances across frames and falls back to direct instancing. This path covers opaque built-in shapes and textured GLB primitives at their initial pose. The GLB viewer, island and mobile examples use their own renderer or host integrations.

## Collect three buoys and sail home

![Buoy run in Chrome with WebGPU](docs/mission.png)

Run these from the repository root with stable Rust. The [workspace CLI](docs/runner.md) lists installed platform tools and starts the mission by default.

```sh
cargo tide doctor
cargo tide run desktop
```

Steer with **WASD** or the arrow keys. Collect the three striped buoys in any order, then sail back to the wooden pier. Drag to orbit and press **R** to restart. Use `cargo tide run web` after the [browser setup](#browser) and open [Buoy run](http://127.0.0.1:8042/?mission). The replay button demonstrates the whole route. Use `cargo tide run desktop island` for free sailing.

[World and triggers](docs/world.md) · [GPU culling](docs/culling.md) · [Compute skinning](docs/skinning.md) · [Resource loading](docs/resources.md)

![Reef running in Chrome with WebGPU](docs/reef.png)

## Inspect an animated model

Run `cargo tide run desktop reef` to inspect a textured, skinned GLB. Drag to orbit, scroll to zoom, press **Space** to pause, or **R** to reset. In a browser, [build the web examples](#browser) and open [Reef](http://127.0.0.1:8042/reef.html). Drag the timeline to examine any pose.

[Animated mesh API and limitations](docs/assets.md) · [Native mobile builds](docs/mobile.md) · [NSH example](docs/nsh.md) · [Performance checks](docs/benchmarks.md)

## Sail to the pier

![Lighthouse Island running in Chrome with WebGPU](docs/web-island.png)

Use a recent stable Rust toolchain. The island ships with the repository. Neither host needs Node.js or a three.js checkout to run.

### Desktop

The native example needs a display and a wgpu-compatible GPU.

```sh
cargo run --locked --example island
```

Steer the sailboat to the wooden pier. **WASD** or the arrow keys move relative to the camera. Drag with the left mouse button to orbit, scroll to zoom, press **R** to reset and **Esc** to exit. The title changes when you dock.

### Browser

Install the Wasm target and matching wasm-bindgen CLI once. Run the following from the repository root.

```sh
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.130 --locked
cargo tide run web island
```

Open [the island on localhost](http://127.0.0.1:8042/) in a WebGPU browser. The build is self-contained. Serve it on loopback or over HTTPS. Opening the HTML file directly will not load the Wasm module.

Use the same steering controls or drag the on-screen stick. Drag on the sea to orbit and pinch to zoom. **航线回放** replays 156 simulation steps and hands back control just before docking. Hold **Left** to finish. The [shared Rust simulation](examples/common/game.rs) advances at 60 Hz, independently of the display refresh rate.

## Build a scene in Rust

```rust
use tide3d::{Mat4, Scene, Vec3};

let mut scene = Scene::new();
let boat = scene.group(None, "boat", Mat4::IDENTITY);
let mast = Mat4::from_scale(Vec3::new(0.1, 2.0, 0.1));
scene.cube(Some(boat), "mast", mast, [255, 198, 72]);
scene.set_local(boat, Mat4::from_translation(Vec3::X));
assert_eq!(scene.instances()[0].matrix[12], 1.0);
```

- **tide3d-world** manages generational entity IDs, fixed steps, nearby queries, XZ obstacles and trigger entry events. It depends only on `tide3d-core`.
- **tide3d-assets** shares versioned resources by key, deduplicates loads and retains the last valid revision after a failed replacement. The native GLB viewer reads and decodes on workers, then prepares replacements on the main thread.
- **tide3d-core** holds the append-only graph, local transforms, inherited visibility and a narrow three.js JSON importer. It has no GPU or window dependencies. It exposes cached instance batches grouped by shape.
- **tide3d** re-exports the core and wgpu. For the original island pipeline, call `Renderer::sync` after editing the scene, then `Renderer::draw` with a camera and a host-owned `Frame`. The host submits once per view update. The renderer reuses GPU buffers and writes the span between the first and last changed instances.
- **nsh** is optional. Its [GpuRenderer adapter](src/nsh.rs) accepts a static, shareable snapshot and records commands on the host's encoder. The offscreen example exercises the adapter without launching a Native Shell app.
- **tide3d-gltf** decodes an in-memory GLB and samples and blends named animation clips into reusable mesh buffers. The [indexed mesh renderer](src/mesh.rs) accepts those meshes or your own vertices and indices. It supports a perspective camera, embedded sRGB color maps and metallic-roughness factors. The [animated NSH view](examples/nsh-reef) supports pause, orbit and remount.

The island renderer draws opaque unit boxes with per-instance color, an orthographic camera, directional shadows and 4× MSAA. It expects an RGBA8Unorm or BGRA8Unorm target. Use positive scales without shear. The scene importer reads one shared unit BoxGeometry, Scene, Group, Mesh, visibility, matrices and the base color of opaque MeshStandardMaterial objects. The glTF path is independent of the three.js JSON importer. General three.js API compatibility and full glTF material support remain future work.

## Verify a change

`cargo tide check` runs formatting, workspace tests, selected doctests and Clippy. `cargo tide smoke` opens native windows and runs the asset, culling, skinning, GPU-driven, scene, lighting and model checks. Use the individual commands below for focused work.

```sh
cargo fmt --all -- --check
cargo test --workspace --locked --all-features --all-targets
cargo clippy --workspace --locked --all-features --all-targets -- -D warnings
cargo run --locked --example island -- --smoke
cargo run --locked --example island -- --replay
cargo run --locked --example island -- --reef-smoke
cargo run --locked --features nsh --example offscreen -- coast.png
```

The first three commands need no display. The smoke run opens a window for eight frames and checks the upload size as the boat moves. The replay prints the final boat transform for the [desktop and browser check](tools/web-parity.md). The offscreen run needs a GPU adapter. It compares direct rendering and the NSH path across a resize and a format change, then writes the first frame to a PNG. See [validation and targets](docs/roadmap.md) for coverage.

### Regenerate the fixtures

The island is an original procedural scene authored with [three.js at 9f7518675](https://github.com/mrdoob/three.js/tree/9f75186752b0f456519e854f49f326e368bfa956). To regenerate the island and fish fixtures, run the following from the repository root with Node.js 22.15 or later.

```sh
node tools/export.mjs /path/to/three.js
node tools/reef.mjs
node tools/check-skin.mjs /path/to/three.js
cargo test --locked --test three --test skin -- --nocapture
```

The exporter normalizes object IDs, uses a seeded layout and records the visible meshes' world matrices separately. The test checks transform semantics against those matrices. Shading uses original WGSL and intentionally covers a small material subset.
