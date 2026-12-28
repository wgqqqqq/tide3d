use super::*;
use crate::{App, Game, GameLoop, Step, Time, world::Shape};

#[test]
fn zero_ticks_then_catch_up_deliver_one_edge_to_each_clock() {
    #[derive(Default)]
    struct Tape {
        fixed: Vec<(bool, bool)>,
        frames: Vec<(bool, bool)>,
    }
    impl Game for Tape {
        fn fixed_update(&mut self, app: &mut App, _: Step) {
            self.fixed.push((
                app.input.pressed(Action::Jump),
                app.input.released(Action::Jump),
            ));
        }
        fn update(&mut self, app: &mut App, _: Time) {
            self.frames.push((
                app.input.pressed(Action::Jump),
                app.input.released(Action::Jump),
            ));
        }
    }
    let mut app = App::new();
    let mut run = GameLoop::new(Tape::default());
    app.input.key(Key::Space, true);
    app.input.key(Key::Space, true);
    app.input.key(Key::Space, false);
    for delta in [0., 3. / HZ] {
        run.advance(
            &mut app,
            Time {
                delta,
                ..Default::default()
            },
        );
    }
    assert_eq!(
        run.game.fixed,
        [(true, true), (false, false), (false, false)]
    );
    assert_eq!(run.game.frames, [(true, true), (false, false)]);
}

#[test]
fn air_taps_do_not_double_jump_and_stale_actors_stop() {
    let mut world = World::new([-5.; 2], [5.; 2]);
    let actor = world.spawn(Vec3::Y, Shape::Actor);
    let mut character = Character::new(actor);
    let mut input = Input::default();
    let mut jumps = 0;
    let mut lands = 0;
    for tick in 0..90 {
        input.set(Action::Jump, tick == 1 || tick >= 10);
        input.begin_tick();
        let m = character.step(&mut world, &input).unwrap();
        jumps += usize::from(m.jumped);
        lands += usize::from(m.landed);
        assert!(m.position.y >= 1.);
        input.end_tick();
    }
    assert_eq!((jumps, lands), (1, 1));
    assert_eq!(character.animation().current(), Locomotion::Idle);
    assert!(world.despawn(actor));
    let other = world.spawn(Vec3::ZERO, Shape::Actor);
    assert!(character.step(&mut world, &input).is_none());
    assert_eq!(world.position(other), Some(Vec3::ZERO));
    assert!(
        Character::with_movement(
            other,
            Movement {
                gravity: f32::NAN,
                ..Default::default()
            }
        )
        .is_err()
    );
}

#[test]
fn fading_interruptions_and_repeated_states_keep_clip_time() {
    let mut a = AnimationState::new("stand");
    a.advance(1.);
    assert!(a.transition("move", 0.5));
    a.advance(0.25);
    assert_eq!(a.weight(), 0.5);
    assert_eq!(a.previous(), Some(("stand", 1.25)));
    assert!(!a.transition("move", 1.));
    assert_eq!(a.elapsed(), 0.25);
    assert!(a.transition("stop", 0.25));
    assert_eq!(a.previous(), Some(("move", 0.25)));
    a.advance(0.25);
    assert_eq!((a.previous(), a.weight()), (None, 1.));
    assert!(a.transition("stand", 0.));
    assert_eq!((a.previous(), a.weight()), (None, 1.));
}

#[test]
fn events_preserve_tick_order_and_drain_once() {
    let mut sounds = SoundEvents::default();
    sounds.emit("step", Vec3::X, 1);
    sounds.emit("coin", Vec3::Z, 1);
    sounds.emit("jump", Vec3::Y, 2);
    assert_eq!(
        sounds.drain().map(|s| s.cue).collect::<Vec<_>>(),
        ["step", "coin", "jump"]
    );
    assert_eq!(sounds.drain().len(), 0);
}
