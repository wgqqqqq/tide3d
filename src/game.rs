//! Fixed simulation, then one presentation update per host frame.
use crate::{
    App, Time,
    world::{FixedClock, HZ},
};

/// Monotonic integer tick, starting at 1. Derive replay time from this counter.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Step {
    pub tick: u64,
    pub delta: f32,
}

/// A game owns its simulation state. Use fixed_update for movement and input,
/// and update for camera, asset publication and other presentation work.
pub trait Game {
    fn fixed_update(&mut self, _app: &mut App, _step: Step) {}
    fn update(&mut self, _app: &mut App, _time: Time) {}
}

/// Run the same game in an embedded host, replay or test, without a surface.
pub struct GameLoop<G> {
    pub game: G,
    clock: FixedClock,
    tick: u64,
}

impl<G: Game> GameLoop<G> {
    pub fn new(game: G) -> Self {
        Self {
            game,
            clock: FixedClock::default(),
            tick: 0,
        }
    }

    pub fn tick(&self) -> u64 {
        self.tick
    }

    /// Discard partial time on suspension without resetting the simulation.
    pub fn reset_clock(&mut self) {
        self.clock.reset();
    }

    /// Advance once for each host frame, including frames with zero fixed steps.
    /// At most six simulation steps run after a long pause.
    pub fn advance(&mut self, app: &mut App, time: Time) {
        for _ in 0..self.clock.ticks(time.delta) {
            self.tick += 1;
            #[cfg(feature = "models")]
            {
                app.animation_time = self.tick as f32 / HZ;
            }
            app.input.begin_tick();
            self.game.fixed_update(
                app,
                Step {
                    tick: self.tick,
                    delta: 1. / HZ,
                },
            );
            app.input.end_tick();
        }
        // Even a zero-tick frame may come from App::run's wall clock.
        #[cfg(feature = "models")]
        {
            app.animation_time = self.tick as f32 / HZ;
        }
        self.game.update(app, time);
        app.input.end_frame();
    }
}

#[cfg(all(feature = "app", not(any(target_os = "android", target_os = "ios"))))]
impl App {
    /// Run a small game at 60 simulation ticks per second. Render once per
    /// host frame. Use [App::run_game] to add a separate presentation update.
    pub fn run_fixed(self, update: impl FnMut(&mut App, Step) + 'static) -> crate::AppResult {
        struct Fixed<F>(F);
        impl<F: FnMut(&mut App, Step)> Game for Fixed<F> {
            fn fixed_update(&mut self, app: &mut App, step: Step) {
                (self.0)(app, step)
            }
        }
        self.run_game(Fixed(update))
    }

    /// Start a game with a fixed-step simulation on the built-in host.
    /// For a simple animation, keep using [App::run].
    pub fn run_game(self, game: impl Game + 'static) -> crate::AppResult {
        let mut runtime = GameLoop::new(game);
        self.run(move |app, time| runtime.advance(app, time))
    }
}

#[test]
fn fixed_updates_precede_frames_and_resume_is_bounded() {
    #[derive(Default)]
    struct Replay(Vec<u64>);
    impl Game for Replay {
        fn fixed_update(&mut self, _: &mut App, step: Step) {
            self.0.push(step.tick);
        }
        fn update(&mut self, _: &mut App, _: Time) {
            self.0.push(0);
        }
    }
    let mut game = GameLoop::new(Replay::default());
    let mut app = App::new();
    for delta in [0., 1. / 30., 1. / 120.] {
        game.advance(
            &mut app,
            Time {
                delta,
                ..Default::default()
            },
        );
    }
    assert_eq!(game.game.0, [0, 1, 2, 0, 0]);
    game.reset_clock();
    game.advance(
        &mut app,
        Time {
            delta: 1. / 120.,
            ..Default::default()
        },
    );
    assert_eq!(game.tick(), 2);
    game.advance(
        &mut app,
        Time {
            delta: 2.,
            ..Default::default()
        },
    );
    assert_eq!(game.tick(), 8);
}

#[cfg(all(test, feature = "models"))]
#[test]
fn animation_time_uses_the_fixed_clock_across_suspension() {
    struct Timed;
    impl Game for Timed {
        fn fixed_update(&mut self, app: &mut App, step: Step) {
            assert_eq!(app.animation_time, step.tick as f32 / HZ);
        }
    }
    let mut run = GameLoop::new(Timed);
    let mut app = App::new();
    run.advance(
        &mut app,
        Time {
            delta: 1. / 30.,
            ..Default::default()
        },
    );
    run.reset_clock();
    app.animation_time = 90.;
    run.advance(&mut app, Time::default());
    assert_eq!(app.animation_time, 2. / HZ);
}
