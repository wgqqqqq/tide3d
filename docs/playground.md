# Fixed-step contacts, joint fades and sound

Use [Playground](../examples/playground.rs) to replay one three-second route without a window, network access or an audio device.

```sh
cargo run --release --locked --example playground
cargo test --locked -p tide3d --lib gameplay
```

## Put bodies in the existing world

```rust
use tide3d::prelude::*;

let mut world = World::new([-20.; 2], [20.; 2]);
let mut physics = Physics::new();
let mut player = Character::new(world.spawn(Vec3::ZERO, Shape::Actor));
let slab = physics.add(&mut world, Vec3::new(2., 0.1, 0.),
    RigidBody::fixed(Vec3::new(2., 0.2, 4.)));
let crate_id = physics.add(&mut world, Vec3::new(2., 3., 1.),
    RigidBody::cube(0.6).bounce(0.55));
let mut sounds = SoundEvents::default();
```

Keep these values in the game. Run one [physics step](../src/gameplay/physics.rs) per `Game::fixed_update` before moving characters. Body centers and character feet are world coordinates. Box dimensions are full lengths.

```rust
for impact in physics.step(&mut world) {
    sounds.emit("thud", impact.position, step.tick);
}
if let Some(foot) = player.step_on(&mut world, &app.input, &physics) {
    app.object(avatar).set_position(foot.position.x, foot.position.y, foot.position.z);
}
```

Read transforms from `world.position(crate_id)`. Apply an impulse with `world.get_mut::<RigidBody>(crate_id).unwrap().impulse(Vec3::Y * 3.)`. The [ECS](ecs.md) owns the component, so `world.despawn(crate_id)` releases the body's state and invalidates its handle. Physics reuses scratch arrays between ticks. Keep dynamic bodies on entities spawned with `Physics::add`, separate from the controlled actor.

- `Physics::new()` uses a ground plane at zero, gravity of 15 units/s² and a step height of 0.3. Configure with `ground`, `gravity` and `step_height`. Character jumps keep the `Movement` gravity defined by the controller.
- `Character::step_on` tests fixed platforms as solid columns with walkable tops. A point foot can jump onto a taller platform, step onto a low one or fall off an edge. Dynamic boxes interact with other boxes and the ground. The point controller does not push them. Existing `World` obstacles and triggers retain their XZ semantics at any elevation. The [flat controller](gameplay.md) remains available through `Character::step`.
- The solver integrates gravity, sorts swept X intervals, tests relative motion along all three axes and resolves the earliest contacts with mass-weighted normal impulses. Restitution is the larger of the two coefficients. Speeds below 0.5 units/s settle without another bounce cue. Each event reports the normal, position, pre-impact speed and participating handles. A missing second handle means ground.
- This is a translation-only box solver. It omits angular response, friction, slopes and joints. World XZ limits clamp centers and cancel outward velocity. After 24 impact rounds, `saturated()` reports a shortened step instead of stepping through remaining contacts. Use it for small interactive groups, and monitor that flag in crowded scenes.

## Blend local poses

`AnimationState::sample_joint` calls a sampler with the active clip and its time in seconds. During a transition it also samples the outgoing clip at its advancing time. Return a [JointPose](../src/gameplay/presentation.rs) with local translation, unit rotation quaternion and scale for each joint. Translation and scale interpolate linearly. Rotation uses spherical interpolation. Compose `pose.matrix()` with the parent and inverse bind transforms for a skinning palette. The example samples a procedural shoulder. Sampling imported clips and forwarding the resulting palette to a skinning backend remain host responsibilities.

## Route cues to PCM or Web Audio

```rust
let mut mixer = SoundMixer::new(48_000, 8);
mixer.register("thud", mono_samples)?;
mixer.enqueue(&mut sounds, listener_position);
mixer.mix(&mut stereo_frames);
```

Keep one mixer on the host. Supply finite mono PCM in [−1, 1] at the output rate. Each block uses `&mut [[f32; 2]]`. Tick N maps to N/60 seconds from the start of the timeline. Late events start in the next block. `enqueue` drains all events, skipping unregistered cues, and applies distance attenuation and left/right panning along world X. The oldest voice gives way when all slots are busy. `mix` overwrites the output including silence and clamps each channel. `reset` clears playing voices and timing while preserving registered PCM.

The [Web Audio adapter](../examples/web/src/effects.rs) starts muted. Call `set_effects(true)` from a click handler and use the returned boolean for the UI. Five effects (jump, land, pickup, gate and thud) are synthesized locally on enable. `effects::play` drains once per presentation frame, rebases that batch's event times, mixes 24 kHz stereo PCM and starts a Web Audio buffer source. Different batches may overlap in the browser. Disabling effects closes the context. No sound device is needed to run the game. The core mixer does not open a desktop audio device.

## Recorded replay

The [report](playground-report.json) compares every foot position, impact time and speed, action event and stereo sample at 30, 60 and 120 Hz presentation rates on the same machine. Each run covers 180 simulation ticks. The player automatically climbs a 0.2-unit step, jumps at tick 31, lands on the 0.8-unit platform at 60, reaches ground at 108, picks up the trigger at 119 and touches the barrier at 140. The dropped box produces five impacts. The joint is in a transition for 37 ticks. All 144,000 stereo frames match across replays, including 40 non-silent frames from a four-sample test impulse. This is a deterministic simulation and mixing check. Browser playback and device latency are separate host checks.
