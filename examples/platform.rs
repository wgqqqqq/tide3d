//! Headless replay of mobile and browser events against the built-in game loop.
//! Run with cargo run --example platform.
use tide3d::{
    platform::{GameHost, TouchPhase::*},
    prelude::*,
};

#[derive(Default)]
struct Pilot {
    position: Vec3,
    jumps: u32,
    aspect: f32,
}

impl Game for Pilot {
    fn fixed_update(&mut self, app: &mut App, step: Step) {
        let speed = if app.input.held(Action::Sprint) {
            6.
        } else {
            3.
        };
        self.position += app.input.direction() * speed * step.delta;
        self.jumps += app.input.pressed(Action::Jump) as u32;
    }

    fn update(&mut self, _: &mut App, time: Time) {
        self.aspect = time.aspect;
    }
}

fn main() {
    let mut app = App::new();
    let mut host = GameHost::new(Pilot::default());
    host.resize(&mut app, 360, 720);
    host.frame(&mut app, 0.);
    host.touch(&mut app, 1, Start, [90., 500.]);
    host.touch(&mut app, 1, Move, [90., 400.]);
    host.touch(&mut app, 2, Start, [280., 580.]);
    host.touch(&mut app, 2, End, [280., 580.]);
    for i in 1..=60 {
        host.frame(&mut app, i as f64 / 60.);
    }

    let before = host.tick();
    host.visible(&mut app, false);
    host.suspend(&mut app);
    host.resize(&mut app, 720, 360);
    host.resume();
    assert!(!host.frame(&mut app, 30.));
    host.visible(&mut app, true);
    assert!(host.frame(&mut app, 31.));
    let resumed = host.tick();
    host.touch(&mut app, 1, Move, [90., 60.]);
    host.touch(&mut app, 3, Start, [600., 240.]);
    host.touch(&mut app, 3, Cancel, [600., 240.]);
    host.frame(&mut app, 31.05);

    let pilot = host.game();
    assert_eq!(resumed, before);
    assert_eq!(pilot.jumps, 1);
    assert_eq!(pilot.aspect, 2.);
    assert!((pilot.position.z + 6.).abs() < 1e-4);
    assert_eq!(app.input.direction(), Vec3::ZERO);
    let report = serde_json::json!({
        "source": "headless input and lifecycle replay",
        "ticks_before_suspend": before,
        "ticks_at_resume": resumed,
        "jumps": pilot.jumps,
        "landscape_aspect": pilot.aspect,
        "forward_millimeters": (-pilot.position.z * 1000.).round() as i32,
        "moving_after_rotation": app.input.direction() != Vec3::ZERO,
    });
    println!("{}", serde_json::to_string_pretty(&report).unwrap());
}
