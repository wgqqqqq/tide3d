//! Game lifecycle for native windows, canvases and embedded surfaces.
//! The host keeps CPU state when a surface is destroyed and recreated.
use crate::{App, Game, GameLoop, Time, gameplay::Action};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TouchPhase {
    Start,
    Move,
    End,
    Cancel,
}

#[derive(Clone, Copy)]
enum Contact {
    Stick([f32; 2]),
    Button(Action),
}

/// Owns one game loop. Pair it with the same [App] for its whole lifetime.
/// Resize before the first frame. Timestamps are monotonic seconds.
///
/// ```
/// use tide3d::prelude::*;
///
/// struct Pilot(Vec3);
/// impl Game for Pilot {
///     fn fixed_update(&mut self, app: &mut App, step: Step) {
///         self.0 += app.input.direction() * step.delta;
///     }
/// }
///
/// let mut app = App::new();
/// let mut host = GameHost::new(Pilot(Vec3::ZERO));
/// host.resize(&mut app, 360, 720);
/// host.touch(&mut app, 1, TouchPhase::Start, [90., 500.]);
/// host.touch(&mut app, 1, TouchPhase::Move, [90., 400.]);
/// host.frame(&mut app, 0.);
/// host.frame(&mut app, 0.05);
/// assert!(host.game().0.z < 0.);
/// ```
pub struct GameHost<G> {
    run: GameLoop<G>,
    size: [u32; 2],
    focused: bool,
    visible: bool,
    suspended: bool,
    last: Option<f64>,
    elapsed: f64,
    contacts: Vec<(u64, Contact)>,
}

impl<G: Game> GameHost<G> {
    pub fn new(game: G) -> Self {
        Self {
            run: GameLoop::new(game),
            size: [0, 0],
            focused: true,
            visible: true,
            suspended: false,
            last: None,
            elapsed: 0.,
            contacts: Vec::new(),
        }
    }

    pub fn game(&self) -> &G {
        &self.run.game
    }

    pub fn game_mut(&mut self) -> &mut G {
        &mut self.run.game
    }

    pub fn tick(&self) -> u64 {
        self.run.tick()
    }

    pub fn active(&self) -> bool {
        self.focused && self.visible && !self.suspended && !self.size.contains(&0)
    }

    /// Reset pending time and transient controls, preserving game progress.
    pub fn reset_transients(&mut self, app: &mut App) {
        self.contacts.clear();
        app.input.release_all();
        self.last = None;
        self.run.reset_clock();
    }

    /// Use the same units for size and touch coordinates. A zero side pauses.
    pub fn resize(&mut self, app: &mut App, width: u32, height: u32) {
        if self.size != [width, height] {
            self.size = [width, height];
            self.reset_transients(app);
        }
    }

    pub fn focus(&mut self, app: &mut App, focused: bool) {
        self.focused = focused;
        if !focused {
            self.reset_transients(app);
        }
    }

    pub fn visible(&mut self, app: &mut App, visible: bool) {
        self.visible = visible;
        if !visible {
            self.reset_transients(app);
        }
    }

    pub fn suspend(&mut self, app: &mut App) {
        self.suspended = true;
        self.reset_transients(app);
    }

    /// Focus, visibility and size are independent gates.
    pub fn resume(&mut self) {
        self.suspended = false;
    }

    /// Advance simulation and presentation. Skip rendering when this returns
    /// false. The first active frame after an interruption advances by zero.
    pub fn frame(&mut self, app: &mut App, seconds: f64) -> bool {
        if !self.active() || !seconds.is_finite() {
            return false;
        }
        let last = self.last.unwrap_or(seconds);
        let delta = (seconds - last).clamp(0., 0.1);
        self.last = Some(last.max(seconds));
        self.elapsed += delta;
        self.run.advance(
            app,
            Time {
                delta: delta as f32,
                elapsed: self.elapsed as f32,
                aspect: self.size[0] as f32 / self.size[1] as f32,
            },
        );
        true
    }

    /// Left-half drag steers in eight directions. Longer drags sprint.
    /// Upper-right quarter of the right half interacts, remaining right taps
    /// jump. Roles stay with pointer IDs until release, even outside the view.
    pub fn touch(&mut self, app: &mut App, id: u64, phase: TouchPhase, point: [f32; 2]) {
        if !self.active() {
            return;
        }
        let index = self.contacts.iter().position(|(key, _)| *key == id);
        let [width, height] = self.size.map(|v| v as f32);
        let [x, y] = point;
        match phase {
            TouchPhase::Start => {
                if index.is_some()
                    || self.contacts.len() >= 10
                    || !(0.0..width).contains(&x)
                    || !(0.0..height).contains(&y)
                {
                    return;
                }
                let role = if x < 0.5 * width {
                    if self
                        .contacts
                        .iter()
                        .any(|(_, c)| matches!(c, Contact::Stick(_)))
                    {
                        return;
                    }
                    Contact::Stick(point)
                } else {
                    let action = if y < height * 0.25 {
                        Action::Interact
                    } else {
                        Action::Jump
                    };
                    app.input.touch(action, true, false);
                    Contact::Button(action)
                };
                self.contacts.push((id, role));
            }
            TouchPhase::Move => {
                if let Some((_, Contact::Stick([ox, oy]))) = index.map(|i| self.contacts[i])
                    && x.is_finite()
                    && y.is_finite()
                {
                    steer(
                        app,
                        (x - ox) / width.min(height),
                        (y - oy) / width.min(height),
                        false,
                    );
                }
            }
            TouchPhase::End | TouchPhase::Cancel => {
                let Some(index) = index else { return };
                let cancel = phase == TouchPhase::Cancel;
                match self.contacts.swap_remove(index).1 {
                    Contact::Stick(_) => steer(app, 0., 0., cancel),
                    Contact::Button(action) => {
                        if !self
                            .contacts
                            .iter()
                            .any(|(_, c)| matches!(c, Contact::Button(a) if *a == action))
                        {
                            app.input.touch(action, false, cancel);
                        }
                    }
                }
            }
        }
    }
}

fn steer(app: &mut App, x: f32, z: f32, cancelled: bool) {
    use Action::*;
    let length = x.hypot(z);
    // Boundaries halfway between cardinal and diagonal directions.
    let threshold = length * std::f32::consts::FRAC_PI_8.sin();
    for (action, component) in [(Left, -x), (Right, x), (Forward, -z), (Back, z)] {
        app.input
            .touch(action, length >= 0.025 && component > threshold, cancelled);
    }
    app.input.touch(Sprint, length >= 0.16, cancelled);
}

#[cfg(test)]
mod tests {
    use super::{TouchPhase::*, *};
    use crate::{
        Step, Vec3,
        gameplay::{Action::*, Key},
    };

    #[derive(Default)]
    struct Probe {
        jumps: usize,
        time: Time,
    }

    impl Game for Probe {
        fn fixed_update(&mut self, app: &mut App, _: Step) {
            self.jumps += app.input.pressed(Jump) as usize;
        }
        fn update(&mut self, _: &mut App, time: Time) {
            self.time = time;
        }
    }

    fn pair() -> (GameHost<Probe>, App) {
        let mut host = GameHost::new(Probe::default());
        let mut app = App::new();
        host.resize(&mut app, 400, 800);
        (host, app)
    }

    #[test]
    fn steering_is_resolution_independent_and_roles_are_captured() {
        for scale in [1, 2, 4] {
            let (mut host, mut app) = pair();
            host.resize(&mut app, 400 * scale, 800 * scale);
            let s = scale as f32;
            host.touch(&mut app, 1, Start, [180. * s, 400. * s]);
            host.touch(&mut app, 1, Move, [186. * s, 399. * s]);
            assert_eq!(app.input.direction(), Vec3::ZERO);
            host.touch(&mut app, 1, Move, [208. * s, 372. * s]);
            assert!(app.input.held(Right) && app.input.held(Forward));
            assert!(!app.input.held(Sprint));
            host.touch(&mut app, 1, Move, [180. * s, 100. * s]);
            assert!(app.input.held(Sprint));
            assert_eq!(app.input.direction(), Vec3::NEG_Z);
            host.touch(&mut app, 2, Start, [300. * s, 400. * s]);
            host.touch(&mut app, 2, Move, [0., 0.]);
            assert!(app.input.held(Jump) && app.input.held(Sprint));
            host.touch(&mut app, 2, Cancel, [f32::NAN, 0.]);
            assert!(!app.input.pressed(Jump));
            host.touch(&mut app, 1, End, [0., 0.]);
            assert_eq!(app.input.direction(), Vec3::ZERO);
            assert!(!app.input.held(Sprint));
        }
    }

    #[test]
    fn only_last_finger_releases_button_and_other_sources_survive() {
        let (mut host, mut app) = pair();
        let p = [300., 600.];
        host.frame(&mut app, 0.);
        host.touch(&mut app, 1, Start, p);
        host.touch(&mut app, 1, Start, p);
        host.touch(&mut app, 2, Start, p);
        host.touch(&mut app, 1, End, p);
        assert!(app.input.held(Jump));
        host.touch(&mut app, 2, End, p);
        assert!(!app.input.held(Jump));
        host.frame(&mut app, 0.005);
        host.frame(&mut app, 0.050);
        assert_eq!(host.game().jumps, 1);
        app.input.key(Key::Space, true);
        app.input.set(Jump, true);
        host.touch(&mut app, 3, Start, p);
        host.touch(&mut app, 3, Cancel, p);
        app.input.key(Key::Space, false);
        assert!(app.input.held(Jump));
        app.input.set(Jump, false);
        assert!(!app.input.held(Jump));
        host.touch(&mut app, 4, Start, p);
        host.touch(&mut app, 4, Cancel, p);
        host.frame(&mut app, 0.1);
        // The brief press of Space is still queued after cancelling finger 4.
        assert_eq!(host.game().jumps, 2);
        host.touch(&mut app, 5, Start, p);
        host.touch(&mut app, 5, Cancel, p);
        host.frame(&mut app, 0.15);
        assert_eq!(host.game().jumps, 2);
    }

    #[test]
    fn lifetime_gates_compose_and_never_replay_background_time() {
        let (mut host, mut app) = pair();
        host.frame(&mut app, 1.);
        host.frame(&mut app, 1.012);
        host.touch(&mut app, 8, Start, [350., 80.]);
        assert!(app.input.pressed(Interact));
        host.focus(&mut app, false);
        host.visible(&mut app, false);
        host.suspend(&mut app);
        host.resume();
        assert!(!host.frame(&mut app, 9.));
        host.visible(&mut app, true);
        assert!(!host.frame(&mut app, 20.));
        host.resize(&mut app, 0, 0);
        host.focus(&mut app, true);
        assert!(!host.frame(&mut app, 21.));
        host.touch(&mut app, 9, Start, [10., 10.]);
        host.resize(&mut app, 800, 400);
        host.touch(&mut app, 9, Move, [10., 300.]);
        assert_eq!(app.input.direction(), Vec3::ZERO);
        assert!(!app.input.pressed(Interact));
        assert!(host.frame(&mut app, 2000.));
        assert_eq!(host.game().time.aspect, 2.);
        assert_eq!(host.game().time.delta, 0.);
        host.frame(&mut app, 2000.012);
        assert_eq!(host.tick(), 0);
        host.frame(&mut app, 2000.025);
        assert_eq!(host.tick(), 1);
    }

    #[test]
    fn repeated_resize_is_harmless_and_rotation_cancels_held_fingers() {
        let (mut host, mut app) = pair();
        host.touch(&mut app, 8, Start, [350., 80.]);
        host.resize(&mut app, 400, 800);
        assert!(app.input.held(Interact));
        host.resize(&mut app, 800, 400);
        assert!(!app.input.held(Interact));
        assert!(!app.input.pressed(Interact));
        host.touch(&mut app, 8, Start, [f32::NAN, 200.]);
        host.touch(&mut app, 8, Start, [800., 200.]);
        assert!(!app.input.held(Jump));
        host.touch(&mut app, 8, Start, [510., 200.]);
        assert!(app.input.held(Jump));
    }

    #[test]
    fn timestamps_are_bounded_and_monotonic() {
        let (mut host, mut app) = pair();
        assert!(!host.frame(&mut app, f64::NAN));
        assert!(host.frame(&mut app, 10.));
        host.frame(&mut app, 9.);
        host.frame(&mut app, 10.);
        assert_eq!(host.tick(), 0);
        assert!(!host.frame(&mut app, f64::INFINITY));
        host.frame(&mut app, 1000.);
        assert_eq!(host.game().time.delta, 0.1);
        assert_eq!(host.tick(), 6);
    }
}

#[cfg(all(target_arch = "wasm32", feature = "browser"))]
pub mod browser;
