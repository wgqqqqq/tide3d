//! cargo run --release --locked --example gameplay
//! One input tape, two display rates. No window, device or audio assets needed.
use serde_json::{Value, json};
use tide3d::{
    gameplay::{Action, Character, Key, Locomotion, SoundEvents},
    prelude::*,
};

struct Runner {
    world: World,
    avatar: NodeId,
    character: Character,
    pickup: Entity,
    wall: Entity,
    sounds: SoundEvents<&'static str>,
    events: Vec<Value>,
    transitions: Vec<Value>,
    last: Locomotion,
    first_block: Option<u64>,
}

impl Game for Runner {
    fn fixed_update(&mut self, app: &mut App, step: Step) {
        let m = self.character.step(&mut self.world, &app.input).unwrap();
        app.object(self.avatar)
            .set_position(m.position.x, m.position.y, m.position.z);
        if m.state != self.last {
            self.transitions
                .push(json!([step.tick, format!("{:?}", m.state)]));
            self.last = m.state;
        }
        if m.jumped {
            self.sounds.emit("jump", m.position, step.tick);
        }
        if m.landed {
            self.sounds.emit("land", m.position, step.tick);
        }
        if m.entered.contains(&self.pickup) {
            self.sounds.emit("pickup", m.position, step.tick);
        }
        if let Some(hit) = m.blocked_by {
            assert_eq!(hit, self.wall);
            if self.first_block.is_none() {
                self.first_block = Some(step.tick);
                self.sounds.emit("bump", m.position, step.tick);
            }
        }
    }

    fn update(&mut self, _: &mut App, _: Time) {
        // In a real host, route each cue to an audio backend here.
        for event in self.sounds.drain() {
            self.events.push(
                json!({"tick":event.tick,"cue":event.cue,"position":event.position.to_array()}),
            );
        }
    }
}

fn replay(hz: u32) -> Value {
    let mut app = App::new();
    let mut world = World::new([-8.; 2], [8.; 2]);
    let actor = world.spawn(Vec3::ZERO, Shape::Actor);
    let game = Runner {
        avatar: app.add(Object::cube(0xff6622)),
        character: Character::new(actor),
        pickup: world.spawn(Vec3::X * 1.25, Shape::Trigger { radius: 0.12 }),
        wall: world.spawn(
            Vec3::X * 3.5,
            Shape::Obstacle {
                x_radius: 0.25,
                z_radius: 1.,
            },
        ),
        world,
        sounds: SoundEvents::default(),
        events: vec![],
        transitions: vec![],
        last: Locomotion::Idle,
        first_block: None,
    };
    let mut runtime = GameLoop::new(game);
    for frame in 0..2 * hz {
        if frame == 0 {
            app.input.key(Key::KeyD, true);
        }
        if frame == hz / 3 {
            app.input.set(Action::Sprint, true);
            // Down and up before the next simulation tick still cause one jump.
            app.input.key(Key::Space, true);
            app.input.key(Key::Space, false);
        }
        if frame == hz {
            app.input.release_all();
        }
        if frame == hz * 4 / 3 {
            app.input.key(Key::ArrowLeft, true);
        }
        if frame == hz * 5 / 3 {
            app.input.key(Key::ArrowLeft, false);
        }
        runtime.advance(
            &mut app,
            Time {
                elapsed: (frame + 1) as f32 / hz as f32,
                delta: 1. / hz as f32,
                aspect: 1.,
            },
        );
    }
    assert_eq!(runtime.tick(), 120);
    let runner = runtime.game;
    let position = runner.world.position(actor).unwrap();
    assert_eq!(position, app.object(runner.avatar).position());
    assert_eq!(runner.last, Locomotion::Idle);
    assert!(runner.first_block.is_some());
    let cues: Vec<_> = runner
        .events
        .iter()
        .map(|event| event["cue"].as_str().unwrap())
        .collect();
    assert_eq!(cues, ["jump", "pickup", "bump", "land"]);
    json!({"ticks":120,"end":position.to_array(),"transitions":runner.transitions,
        "first_collision":runner.first_block,"host_events":runner.events})
}

fn main() {
    let result = replay(30);
    assert_eq!(result, replay(120));
    println!(
        "{}",
        serde_json::to_string_pretty(
            &json!({"presentation_hz":[30,120],"identical":true,"replay":result})
        )
        .unwrap()
    );
}

#[test]
fn simulation_and_cues_do_not_depend_on_frame_rate() {
    let result = replay(30);
    assert_eq!(result, replay(60));
    assert_eq!(result, replay(120));
}
