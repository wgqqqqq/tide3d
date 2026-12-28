# Characters

Enable the `models` feature. Use a scene node for a single animated character.

```rust
use tide3d::prelude::*;

let mut app = App::new();
let scout = app.load_character("crates/tide3d-gltf/tests/data/scout.glb").await?;
app.play(scout, "Walk", 0.25)?;
app.object(scout).set_position(2., 0., 1.);

// Only a manual renderer needs to set the clock. Trigger a one-shot on arrival.
app.animation_time = 3.;
app.play_once(scout, "Wave", 0.2)?;
```

For embedded assets use `app.add_character(Model::from_glb(bytes)?)?` with
`tide3d::gltf::Model`. Both helpers select the first skin. For a formation,
`add_crowd` accepts an explicit skin, placements and independent phase offsets
and speeds. Call `play` on the group to switch all its actors together. A
single character is a group of one. Each group has its own GPU resources.

## Animation semantics

- `App::run` sets `app.animation_time` from elapsed seconds. `GameLoop` and `GameHost` use fixed simulation time, so suspension cannot advance a clip. Override this in the presentation callback for custom playback. The selected clip starts at the current
  time. Repeating `play` with the same looping action keeps its original start.
  Each `play_once` starts a new action and holds the last key on completion.
- The last argument is a fade duration in seconds. Zero cuts immediately.
  The previous and current clips advance independently while the blend weight
  moves linearly from zero to one. An interruption uses the previous target
  as its source, so rapid changes can cause a discontinuity.
- The GLB loader reads every animation. All channels must use supported
  LINEAR or STEP translation, rotation or scale keys. An unsupported channel
  in any clip rejects the asset. Neither morph weights nor cubic splines are
  supported. A missing component takes its rest value on each sample.
- Inspect `model.clips()` for names and durations. Unnamed clips are called
  `Animation N` with zero-based source index N. Named playback rejects
  ambiguous names. For explicit indices use `model.sample_clip(index, t)`
  or `model.sample_blend((a, ta), (b, tb), weight)`. Existing `model.sample`
  and `model.sample_pose` still clamp to the first clip.
- Scene playback requires compute and uses the crowd renderer's vertex
  lighting and material base colors. For CPU deformation use
  `AnimationMixer::default()`, `mixer.play(&model, "Walk", now, 0.25)?`
  and `mixer.sample(&mut model, now)?`. The same mixer drives
  `Crowd::sample_mixer` when a custom host owns command submission.

The GPU stores clips in one table per group. A frame uploads 16 bytes of
animation controls or 48 during a fade. Joint palettes and scratch space
scale with actor and node counts independently of clip count. Each active
lane interpolates local translations, scales and shortest-path quaternion
rotations before composing parent transforms and applying inverse binds.
Existing [visibility compaction](crowd.md) preserves actor clocks.

## Navigation and verification

```rust
let mut map = NavGrid::new(5, 3)?;
map.set_blocked([2, 1], true)?;
let route = map.path([0, 1], [4, 2]).ok_or("unreachable")?;
```

The deterministic A* search returns inclusive [x, z] cells using four
unit-cost directions. Replan when obstacles change. The application maps
cells to world coordinates, chooses traversal speed and turns the character.
This grid does not account for actor radius or dynamic avoidance.

Run `cargo run --locked --features models --example characters`. The
[example](../examples/characters.rs) routes Scout around three blocked cells,
plays Idle, Walk and Wave and renders five PNGs under `target/characters/`.
It also checks the arm moves on screen and compares every joint matrix from
a separate GPU dispatch against CPU samples, including both transitions
and the held pose. Readback is only for diagnostics. The
[recorded run](characters-report.json) reports the largest absolute matrix
element error. Its tolerance is 0.001.

Scout is an original eleven-joint robot facing +Z, with the origin at its
feet. Regenerate the bundled GLB with
`python3 crates/tide3d-gltf/tests/data/scout.py` using the standard library.
