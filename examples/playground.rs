//! Replay fixed box contacts, climbing, joint fades and host PCM blocks.
//! cargo run --release --locked --example playground
use serde_json::{Value, json};
use tide3d::{Quat, prelude::*};

struct Playground {
    world: World,
    physics: Physics,
    player: Character,
    crate_id: Entity,
    trigger: Entity,
    motion: Vec<[f32; 3]>,
    impacts: Vec<(u64, f32)>,
    transitions: Vec<(&'static str, u64)>,
    sounds: SoundEvents<&'static str>,
    mixer: SoundMixer<&'static str>,
    pcm: Vec<[f32; 2]>,
    block: usize,
    fades: usize,
    blocked: bool,
}

impl Game for Playground {
    fn fixed_update(&mut self, app: &mut App, step: Step) {
        for hit in self.physics.step(&mut self.world) {
            assert_eq!(hit.body, self.crate_id);
            self.impacts.push((step.tick, hit.speed));
            self.sounds.emit("impact", hit.position, step.tick);
        }
        assert!(!self.physics.saturated());
        let motion = self
            .player
            .step_on(&mut self.world, &app.input, &self.physics)
            .unwrap();
        self.motion.push(motion.position.to_array());
        for (event, active) in [
            ("jump", motion.jumped),
            ("land", motion.landed),
            ("pickup", motion.entered.contains(&self.trigger)),
            ("wall", !self.blocked && motion.blocked_by.is_some()),
        ] {
            if active {
                self.transitions.push((event, step.tick));
                self.sounds.emit("impact", motion.position, step.tick);
            }
        }
        self.blocked |= motion.blocked_by.is_some();

        let anim = self.player.animation();
        self.fades += usize::from(anim.previous().is_some());
        let shoulder = anim.sample_joint(|state, t| {
            let angle = match state {
                Locomotion::Walk => (t * 7.).sin() * 0.3,
                Locomotion::Jump => 1.2,
                Locomotion::Fall => 0.65,
                _ => 0.,
            };
            JointPose {
                translation: Vec3::Y,
                rotation: Quat::from_rotation_x(angle),
                ..Default::default()
            }
        });
        assert!(shoulder.rotation.is_normalized() && shoulder.matrix().is_finite());
    }

    fn update(&mut self, _: &mut App, _: Time) {
        self.mixer.enqueue(&mut self.sounds, Vec3::ZERO);
        let start = self.pcm.len();
        self.pcm.resize(start + self.block, [0.; 2]);
        self.mixer.mix(&mut self.pcm[start..]);
    }
}

fn replay(hz: usize) -> Playground {
    let mut app = App::new();
    let mut world = World::new([-10.; 2], [10.; 2]);
    let physics = Physics::new();
    let player = Character::new(world.spawn(Vec3::ZERO, Shape::Actor));
    // Automatic step, raised landing and a tall barrier.
    for (x, height, width) in [(1.5, 0.2, 1.5), (3.25, 0.8, 2.), (7., 2., 0.4)] {
        physics.add(
            &mut world,
            Vec3::new(x, height * 0.5, 0.),
            RigidBody::fixed(Vec3::new(width, height, 2.)),
        );
    }
    let crate_id = physics.add(
        &mut world,
        Vec3::new(3., 4., 2.),
        RigidBody::cube(0.6).bounce(0.55),
    );
    let trigger = world.spawn(Vec3::new(5.9, 0., 0.), Shape::Trigger { radius: 0.15 });
    let mut mixer = SoundMixer::new(48_000, 8);
    // A four-sample test impulse. No audio device or downloaded clips needed.
    mixer.register("impact", [0.9, -0.45, 0.22, -0.08]).unwrap();
    let mut run = GameLoop::new(Playground {
        world,
        physics,
        player,
        crate_id,
        trigger,
        motion: vec![],
        impacts: vec![],
        transitions: vec![],
        sounds: SoundEvents::default(),
        mixer,
        pcm: vec![],
        block: 48_000 / hz,
        fades: 0,
        blocked: false,
    });
    app.input.set(Action::Right, true);
    for frame in 0..3 * hz {
        if frame == hz / 2 {
            app.input.set(Action::Jump, true);
            app.input.set(Action::Jump, false);
        }
        run.advance(
            &mut app,
            Time {
                delta: 1. / hz as f32,
                ..Default::default()
            },
        );
    }
    assert_eq!(run.tick(), 180);
    run.game
}

fn verify() -> Value {
    let run = replay(30);
    for hz in [60, 120] {
        let other = replay(hz);
        assert_eq!(run.motion, other.motion);
        assert_eq!(run.impacts, other.impacts);
        assert_eq!(run.transitions, other.transitions);
        assert_eq!(run.fades, other.fades);
        assert!(run.pcm == other.pcm);
    }
    assert_eq!(
        run.transitions
            .iter()
            .map(|entry| entry.0)
            .collect::<Vec<_>>(),
        ["jump", "land", "land", "pickup", "wall"]
    );
    assert!(run.motion.iter().any(|p| p[1] == 0.2));
    assert!(run.motion.iter().any(|p| p[1] == 0.8));
    assert!(run.impacts.len() >= 2 && run.fades > 0);
    let active = run.pcm.iter().filter(|s| s[0] != 0. || s[1] != 0.).count();
    assert!(active > 0);
    json!({"presentation_hz":[30,60,120],"ticks":run.motion.len(),"identical":true,
           "transitions":run.transitions,"crate_impacts_tick_speed":run.impacts,
           "platforms":[0.2,0.8],"final_foot":run.motion.last(),"joint_fade_ticks":run.fades,
           "pcm_rate":48000,"pcm_frames":run.pcm.len(),"non_silent_frames":active})
}

fn main() {
    println!("{}", serde_json::to_string_pretty(&verify()).unwrap());
}

#[test]
fn fixed_motion_and_stereo_match_across_frame_rates() {
    verify();
}
