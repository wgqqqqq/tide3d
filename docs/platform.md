# A game loop for embedded surfaces

Use [GameHost](../src/platform.rs) when a window, canvas, or existing application owns the event loop. Keep one `App` and one host for the lifetime of the game. Recreate GPU resources independently. The [mobile session](../examples/mobile/src/session.rs) wires this up for [Expedition](../examples/expedition.rs) and [Aurora](../examples/aurora.rs).

```rust
use tide3d::{platform::{GameHost, TouchPhase}, prelude::*};

struct Player(Vec3);

impl Game for Player {
    fn fixed_update(&mut self, app: &mut App, step: Step) {
        self.0 += app.input.direction() * 3.0 * step.delta;
    }
}

let mut app = App::new();
let mut host = GameHost::new(Player(Vec3::ZERO));
host.resize(&mut app, 360, 720);
host.touch(&mut app, 7, TouchPhase::Start, [90., 450.]);
host.touch(&mut app, 7, TouchPhase::Move, [90., 400.]);
host.frame(&mut app, 0.);
host.frame(&mut app, 0.05);
assert!(host.game().0.z < 0.);
```

Call `host.frame(&mut app, seconds)` with an absolute monotonic timestamp in seconds. Convert web animation timestamps from milliseconds before passing them in. If the result is true, render using `renderer.render(frame, &mut app)?`. The first frame has zero delta. Later deltas are limited to 100 ms. Each fixed update sees its own input edges, even when a tap ends between two simulation ticks.

| Event | Call | Result |
| --- | --- | --- |
| View created or resized | `host.resize(&mut app, w, h)` | New dimensions cancel controls and reset the clock. A zero side prevents updates. Repeating the same size is safe. |
| Focus changed | `host.focus(&mut app, focused)` | Losing focus releases controls and pauses simulation. |
| Occlusion or page visibility changed | `host.visible(&mut app, visible)` | Hidden views do not advance. |
| OS suspended the app | `host.suspend(&mut app)` | Discard partial time and pending actions. The owner can drop the view. |
| OS resumed the app | `host.resume()` | Check focus, visibility and size independently. Resume with zero elapsed step. |
| Device or surface lost | `host.reset_transients(&mut app)` | Cancel controls and pending time while rebuilding the GPU view. |

## Controls

Pass pointer IDs and top-left-relative coordinates in the same units as the viewport. Convert canvas-relative CSS coordinates to drawing-buffer pixels if using the buffer size. Finish each ID with `End` or `Cancel`, including lost pointer capture. Pointer roles stay fixed during a drag.

- The first left-side contact sets a floating stick origin. Travel under 2.5% of the shorter side is ignored. Eight directions map to the same actions as the keyboard. At 16% travel the stick also holds `Sprint`.
- In the right half, the top quarter sends `Interact`. The rest sends `Jump`. Releasing one of several contacts on a button leaves it held until the last release.
- Keyboard and manual `app.input.set` states remain independent of touch. Games can supply custom controls by feeding those input sources instead of forwarding the default gestures.

Run `cargo run --example platform` to reproduce the [recorded replay](platform-report.json). The [example](../examples/platform.rs) sprints for one second, jumps, suspends, rotates and resumes after 30 seconds. It checks that simulation ticks stay at 60 across the pause and stale contacts cannot restart movement. This replay runs without a display or GPU.
