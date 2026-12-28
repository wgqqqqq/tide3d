//! Alpine Relay. W starts and accelerates, S brakes, A/D steer. Arrow keys
//! work too. Collect the twelve gold diamonds and press Enter to reset.
#[allow(dead_code)]
#[path = "common/world_stream.rs"]
pub(crate) mod stream;

use std::f32::consts::{FRAC_PI_4, TAU};
use tide3d::{prelude::*, world::HZ};

pub const LENGTH: u32 = 1200;
const LANES: [f32; 12] = [1.9, -2.2, 0., 2.6, -2.7, -2.1, 2., 0., -2.5, 2.6, 0., 2.4];
const GOLD: u32 = 0xffb21c;
const ICE: u32 = 0x33fff1;
const INK: u32 = 0x152347;
const WHITE: u32 = 0xfffadc;

fn checkpoint(i: usize) -> f64 {
    (24 + 100 * i).min(LENGTH as usize) as f64
}

struct Run {
    ticks: u32,
    distance: f64,
    speed: f32,
    lane: f32,
    steering: f32,
    next: usize,
    collected: u16,
    pickup: Option<u32>,
}

impl Default for Run {
    fn default() -> Self {
        Self {
            ticks: 0,
            distance: 0.,
            speed: 0.,
            lane: LANES[0],
            steering: 0.,
            next: 0,
            collected: 0,
            pickup: None,
        }
    }
}

impl Run {
    fn finished(&self) -> bool {
        self.distance >= f64::from(LENGTH)
    }

    fn advance(&mut self, input: &Input, dt: f32) {
        if input.pressed(Action::Interact) {
            *self = Self::default();
            return;
        }
        if self.finished() || (self.ticks == 0 && !input.pressed(Action::Forward)) {
            return;
        }
        self.ticks += 1;
        let target = if input.held(Action::Back) {
            10.
        } else if input.held(Action::Forward) {
            47.
        } else {
            38.
        };
        self.speed += (target - self.speed).clamp(-29. * dt, 15. * dt);
        let turn = input.axis(Action::Left, Action::Right);
        self.steering += (turn - self.steering) * (12. * dt).min(1.);
        let previous = self.lane;
        let lateral = self.steering * (0.33 * self.speed).min(7.5);
        self.lane = (previous + lateral * dt).clamp(-3.5, 3.5);
        if self.lane.abs() >= 3.5 {
            self.steering = 0.;
        }

        // Test at the crossing instant, even if the car passes the entire
        // pickup between render frames. Only one gate can be near a fixed step.
        let start = self.distance;
        self.distance = (start + f64::from(self.speed * dt)).min(f64::from(LENGTH));
        if let Some(lane) = LANES.get(self.next) {
            let gate = checkpoint(self.next);
            if self.distance >= gate {
                let t = ((gate - start) / (self.distance - start)) as f32;
                let crossing = previous + t * (self.lane - previous);
                if (crossing - lane).abs() <= 1.5 {
                    self.collected |= 1 << self.next;
                    self.pickup = Some(self.ticks);
                }
                self.next += 1;
            }
        }
        if self.finished() {
            self.speed = 0.;
            self.steering = 0.;
        }
    }
}

pub struct Relay {
    road: stream::Animation,
    run: Run,
    gate: NodeId,
    signals: [NodeId; LANES.len()],
    diamond: NodeId,
    finish: NodeId,
    sparkles: NodeId,
}

fn block(color: u32, [x, y, z]: [f32; 3], [w, h, d]: [f32; 3]) -> Object {
    Object::cube(color).at(x, y, z).scale(w, h, d)
}

pub fn build() -> Result<(App, Relay), String> {
    let (mut app, road) = stream::create()?;
    app.title = "Tide3D · Alpine Relay   |   WASD or arrows   |   Enter to restart".into();
    let glow = app.add_material(StandardMaterial::new().unlit());
    // Reuse a single arch at the next checkpoint. Its lamps show each hit
    // and miss, so the desktop game is readable even without a browser HUD.
    let gate = app.add(Object::group());
    for s in [-1., 1.] {
        let x = s * 4.9;
        app.add_to(gate, block(INK, [x, 2.5, 0.], [0.5, 5., 0.6]));
        for i in 0..5 {
            app.add_to(
                gate,
                block(ICE, [x, 0.64 + 0.91 * i as f32, 0.31], [0.3, 0.55, 0.06]).material(glow),
            );
        }
    }
    app.add_to(gate, block(INK, [0., 5., 0.], [10.6, 0.94, 0.72]));
    app.add_to(
        gate,
        block(ICE, [0., 4.56, 0.37], [10.5, 0.09, 0.05]).material(glow),
    );
    let signals = std::array::from_fn(|i| {
        app.add_to(
            gate,
            block(ICE, [(i as f32 - 5.5) * 0.82, 5., 0.38], [0.6, 0.38, 0.07]).material(glow),
        )
    });
    let finish = app.add_to(gate, Object::group());
    for i in 0..24 {
        app.add_to(
            finish,
            block(
                if (i + i / 12) % 2 == 0 { WHITE } else { INK },
                [
                    (i % 12) as f32 * 0.8 - 4.4,
                    5.69 + (i / 12) as f32 * 0.4,
                    0.,
                ],
                [0.8, 0.4, 0.14],
            ),
        );
    }
    let diamond = app.add_to(gate, Object::group());
    app.add_to(
        diamond,
        Object::torus(GOLD).scale(3.38, 3.38, 0.65).material(glow),
    );
    app.add_to(
        diamond,
        Object::cube(GOLD)
            .rotate(0., 0., FRAC_PI_4)
            .scale(1.08, 1.08, 0.35),
    );
    app.add_to(
        diamond,
        block(WHITE, [0., 0., 0.18], [0.5, 0.5, 0.05])
            .rotate(0., 0., FRAC_PI_4)
            .material(glow),
    );

    let sparkles = app.add(Object::group());
    for i in 0..14 {
        let a = TAU * i as f32 / 14.;
        app.add_to(
            sparkles,
            block(
                if i % 2 == 0 { GOLD } else { WHITE },
                [a.cos(), a.sin(), 0.],
                [0.13, 0.047, 0.052],
            )
            .rotate(0., 0., a)
            .material(glow),
        );
    }
    let mut game = Relay {
        road,
        run: Run::default(),
        gate,
        signals,
        diamond,
        finish,
        sparkles,
    };
    game.present(&mut app)?;
    Ok((app, game))
}

impl Relay {
    /// Speed (km/h), distance (m), collected, available, ready/racing/finished.
    pub fn progress(&self) -> [u32; 5] {
        let race = &self.run;
        [
            (race.speed * 3.6).round() as u32,
            race.distance as u32,
            race.collected.count_ones(),
            LANES.len() as u32,
            if race.finished() {
                2
            } else {
                u32::from(race.ticks != 0)
            },
        ]
    }

    pub fn elapsed_ms(&self) -> u32 {
        (u64::from(self.run.ticks) * 1000 / HZ as u64) as u32
    }

    fn present(&mut self, app: &mut App) -> AppResult {
        let race = &self.run;
        self.road.drive(
            app,
            race.distance,
            f64::from(race.lane),
            -race.steering * 0.15,
        )?;
        // Keep the last arch in place until it is behind the chase camera.
        let index = if race.next > 0 && race.distance - checkpoint(race.next - 1) < 10. {
            race.next - 1
        } else {
            race.next
        };
        let (p, yaw) = self.road.anchor(checkpoint(index), 0.);
        app.object(self.gate)
            .set_position(p.x, p.y, p.z)
            .set_rotation(0., yaw, 0.);
        for (i, &lamp) in self.signals.iter().enumerate() {
            let color = if race.collected & (1 << i) != 0 {
                GOLD
            } else if i < race.next {
                0xfa4d61
            } else if i == race.next {
                WHITE
            } else {
                0x375975
            };
            app.object(lamp).set_color(color);
        }
        app.object(self.finish).set_visible(index == LANES.len());
        let t = app.animation_time;
        app.object(self.diamond)
            .set_visible(index == race.next && index < LANES.len())
            .set_position(
                LANES.get(index).copied().unwrap_or_default(),
                1.75 + 0.24 * (3. * t).sin(),
                0.,
            )
            .set_rotation(0., 0.36 * (4. * t).sin(), 0.);
        let burst = race
            .pickup
            .map(|tick| (race.ticks - tick) as f32 / (0.52 * HZ));
        let mut sparks = app.object(self.sparkles);
        sparks.set_visible(burst.is_some_and(|age| age < 1.));
        if let Some(age) = burst.filter(|&age| age < 1.) {
            let (p, yaw) = self.road.anchor(race.distance, f64::from(race.lane));
            let size = 0.95 + 2.8 * age;
            sparks
                .set_position(p.x, p.y + 1.7 + age, p.z)
                .set_rotation(0., yaw, 0.)
                .set_scale(size, size * 0.7, 1.);
        }
        Ok(())
    }
}

impl Game for Relay {
    fn fixed_update(&mut self, app: &mut App, step: Step) {
        let complete = self.run.finished();
        self.run.advance(&app.input, step.delta);
        if !complete && self.run.finished() {
            let [_, _, score, total, _] = self.progress();
            println!(
                "Alpine Relay  {score}/{total}  {:.3} s  ·  Enter to restart",
                self.elapsed_ms() as f32 / 1000.
            );
        }
    }

    fn update(&mut self, app: &mut App, _: Time) {
        self.present(app)
            .expect("the race owns a bounded road window");
    }
}

fn main() -> AppResult {
    let (app, relay) = build()?;
    app.run_game(relay)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tide3d::gameplay::Key;

    fn advance(app: &mut App, game: &mut GameLoop<Relay>, frames: usize) {
        for _ in 0..frames {
            game.advance(
                app,
                Time {
                    delta: 1. / HZ,
                    ..Default::default()
                },
            );
        }
    }

    #[test]
    fn tap_to_cruise_brake_miss_and_restart() -> AppResult {
        let (mut app, relay) = build()?;
        let mut game = GameLoop::new(relay);
        let ready = [0, 0, 0, 12, 0];
        let eye = app.camera.eye;
        advance(&mut app, &mut game, 4);
        assert_eq!(game.game.progress(), ready);
        app.input.key(Key::ArrowUp, true);
        app.input.key(Key::ArrowUp, false);
        advance(&mut app, &mut game, 200);
        let [speed, _, score, _, state] = game.game.progress();
        assert_eq!((speed, score, state), (137, 1, 1));
        app.input.key(Key::KeyS, true);
        advance(&mut app, &mut game, 80);
        assert_eq!(game.game.progress()[0], 36);
        app.input.key(Key::KeyS, false);
        advance(&mut app, &mut game, 165);
        assert_eq!(game.game.run.next, 2);
        assert_eq!(game.game.progress()[2], 1);
        app.input.key(Key::Enter, true);
        advance(&mut app, &mut game, 1);
        assert_eq!(game.game.progress(), ready);
        assert_eq!(game.game.elapsed_ms(), 0);
        assert_eq!(app.camera.eye, eye);
        assert!(app.object(game.game.diamond).visible());
        Ok(())
    }

    #[test]
    fn all_twelve_pickups_are_reachable_at_full_throttle() -> AppResult {
        let (mut app, relay) = build()?;
        let mut game = GameLoop::new(relay);
        app.input.key(Key::KeyW, true);
        for _ in 0..1800 {
            let run = &game.game.run;
            if run.finished() {
                break;
            }
            let target = LANES.get(run.next).copied().unwrap_or_default();
            app.input.key(Key::KeyA, run.lane > target + 0.3);
            app.input.key(Key::ArrowRight, run.lane < target - 0.3);
            advance(&mut app, &mut game, 1);
        }
        let finish = game.game.progress();
        let elapsed = game.game.elapsed_ms();
        assert_eq!(finish, [0, LENGTH, 12, 12, 2]);
        assert!((27_000..28_000).contains(&elapsed));
        assert!(app.object(game.game.finish).visible());
        assert!(!app.object(game.game.diamond).visible());
        advance(&mut app, &mut game, 60);
        assert_eq!(game.game.progress(), finish);
        assert_eq!(game.game.elapsed_ms(), elapsed);
        Ok(())
    }
}
