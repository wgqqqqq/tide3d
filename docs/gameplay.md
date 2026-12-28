# Input, movement and animation state

Run `cargo run --release --locked --example gameplay` from the checkout. The [two-second replay](../examples/gameplay.rs) uses the same [game loop](runtime.md) as an interactive application. It needs no surface, model or audio device.

## One actor

A game can keep its world, character and scene node together. Create the character with `Character::new(world.spawn(Vec3::ZERO, Shape::Actor))`. In `Game::fixed_update`, move the actor once and publish its position.

```rust
let Some(motion) = self.character.step(&mut self.world, &app.input) else {
    return;
};
let p = motion.position;
app.object(self.avatar).set_position(p.x, p.y, p.z);
if motion.landed {
    self.sounds.emit("land", p, step.tick);
}
```

`CharacterMotion` includes the blocking entity, entered triggers, movement state and jump and landing edges. Trigger IDs borrow the [world's](world.md) reusable storage. Consume them before the next world mutation. Missing, recycled or foreign actor IDs return `None`.

The controller accelerates toward the desired horizontal velocity. XZ motion uses the world's 60 Hz segment sweep. An obstacle cancels that step. Jump speed and gravity control the displayed elevation above the world's ground position. An airborne actor still collides with the same obstacles and triggers. This is a kinematic character on a flat playfield. Rigid-body impulses, slopes and elevated platforms need additional physics. Customize velocities and acceleration with `Character::with_movement` and `gameplay::Movement`.

## Actions

| Physical inputs | Action |
| --- | --- |
| W, A, S, D or arrow keys | Forward (−Z), Left (−X), Back (+Z), Right (+X) |
| Shift, either side | Sprint |
| Space | Jump |
| E or Enter | Interact |

The built-in desktop and Web hosts feed `app.input`. Escape still exits the desktop window. The animated browser host listens on the window, ignores text fields, ignores repeated presses and removes its listeners when its canvas disconnects. Window blur releases held actions and cancels pending presses. Custom hosts should call `input.release_all()` on focus loss or suspension.

- `input.bind(gameplay::Key::KeyE, Action::Custom(1))` reassigns a physical key.
- `input.set(Action::Forward, true)` and `input.set(Action::Forward, false)` control one virtual button from a replay, gamepad or touch widget. Physical aliases and the virtual button remain active until the last source releases.
- `input.held(action)` reads the current level. `pressed` and `released` are transition flags. Both can be true after a short tap. Same-kind transitions in one interval coalesce.
- `input.direction()` returns normalized XZ motion. Opposite directions cancel.

`GameLoop::advance` handles the tick and frame boundaries. Each transition reaches the fixed simulation once, even if a frame has no tick or several catch-up ticks. The presentation callback has independent edge flags. A custom loop can call `begin_tick` before each fixed update, `end_tick` afterwards and `end_frame` after presentation work. A normal `App::run` callback uses frame edges only.

## Animation and host events

`character.animation()` provides the current `Locomotion` state and elapsed time. The generic `AnimationState<S>` accepts application-defined states. Call `transition(next, fade_seconds)` to change state and `advance(delta)` to advance both clocks. While fading, `previous()` returns the previous state and time, and `weight()` gives the current state's linear weight. Repeating the same state keeps the clock moving. An interruption starts from the latest target. The application maps these values to poses or clips. The [GPU crowd](crowd.md) still samples one clip.

Keep a `SoundEvents<K>` queue in the game. Emit cue IDs, world positions and tick numbers during simulation. In `Game::update`, pass each item from `sounds.drain()` to the host in order. Draining once per frame bounds retained events between presentations. This interface supplies event data only. The host owns audio assets, mixing and playback.

## Verification

[The recorded replay](gameplay-report.json) injects a virtual sprint, a short Space tap, held movement, focus loss and a direction change. At 30 and 120 presentation frames per second, both runs ended after 120 simulation ticks with the same position, state transitions, collision tick and cue sequence. The example test additionally checks 60 Hz.

| Cue | Simulation tick |
| --- | ---: |
| Jump | 21 |
| Pickup | 25 |
| Collision | 46 |
| Landing | 59 |

`cargo test --locked --lib -p tide3d gameplay` checks alias handling, focus changes, independent edge delivery, stale IDs, jump gating, animation interruptions and queue draining. `cargo test --locked --example gameplay` checks the three presentation rates. A separate Chrome 159 WebGPU smoke run exercised key repeats, overlapping aliases, blur, input fields and same-frame taps. Removing the canvas released all three keyboard and blur handlers.
