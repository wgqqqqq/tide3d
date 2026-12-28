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

#[test]
fn fast_box_bounces_off_thin_wall_and_cannot_outlive_entity() {
    let mut world = World::new([-100.; 2], [100.; 2]);
    let mut physics = Physics::new().gravity(0.);
    let wall = physics.add(
        &mut world,
        Vec3::Y,
        RigidBody::fixed(Vec3::new(0.02, 2., 1.)),
    );
    let body = physics.add(
        &mut world,
        Vec3::new(-4., 1., 0.),
        RigidBody::cube(0.5).bounce(0.5),
    );
    assert!(
        world
            .get_mut::<RigidBody>(body)
            .unwrap()
            .impulse(Vec3::X * 600.)
    );
    let hits = physics.step(&mut world);
    assert_eq!(hits.len(), 1);
    assert_eq!(
        (hits[0].body, hits[0].other, hits[0].normal),
        (body, Some(wall), -Vec3::X)
    );
    assert_eq!(world.get::<RigidBody>(body).unwrap().velocity().x, -300.);
    assert!((world.position(body).unwrap().x + 3.39).abs() < 1e-4);
    assert!(world.despawn(body));
    let replacement = world.spawn(Vec3::Y, Shape::Actor);
    assert!(physics.step(&mut world).is_empty());
    assert!(world.get::<RigidBody>(replacement).is_none());
    assert_eq!(world.position(replacement), Some(Vec3::Y));
}

#[test]
fn elastic_boxes_preserve_linear_momentum_and_impact_order() {
    let mut world = World::new([-10.; 2], [10.; 2]);
    let mut physics = Physics::new().gravity(0.);
    let a = physics.add(
        &mut world,
        Vec3::new(-1., 0.5, 0.),
        RigidBody::cube(1.).mass(2.).bounce(1.),
    );
    let b = physics.add(&mut world, Vec3::new(1., 0.5, 0.), RigidBody::cube(1.));
    world
        .get_mut::<RigidBody>(a)
        .unwrap()
        .impulse(Vec3::X * 12.);
    for _ in 0..20 {
        physics.step(&mut world);
        assert!(!physics.saturated());
    }
    let (va, vb) = (
        world.get::<RigidBody>(a).unwrap().velocity(),
        world.get::<RigidBody>(b).unwrap().velocity(),
    );
    assert!((va.x - 2.).abs() < 1e-5 && (vb.x - 8.).abs() < 1e-5);
    assert_eq!(2. * va + vb, Vec3::X * 12.);
}

#[test]
fn resting_support_preserves_other_motion() {
    let mut world = World::new([-10.; 2], [10.; 2]);
    let mut physics = Physics::new();
    let a = physics.add(&mut world, Vec3::new(0., 0.5, 0.), RigidBody::cube(1.));
    let b = physics.add(&mut world, Vec3::new(0., 1.5, 0.), RigidBody::cube(1.));
    let c = physics.add(&mut world, Vec3::new(0., 0.5, 3.), RigidBody::cube(1.));
    world.get_mut::<RigidBody>(c).unwrap().impulse(Vec3::X);
    for _ in 0..60 {
        assert!(physics.step(&mut world).is_empty());
        assert!(!physics.saturated());
    }
    assert!((world.position(a).unwrap().y - 0.5).abs() < 1e-3);
    assert!((world.position(b).unwrap().y - 1.5).abs() < 1e-3);
    assert!((world.position(c).unwrap().x - 1.).abs() < 1e-3);
}

#[test]
fn foot_climbs_steps_stops_at_wall_and_recovers_on_removal() {
    let mut world = World::new([-10.; 2], [10.; 2]);
    let actor = world.spawn(Vec3::ZERO, Shape::Actor);
    let mut character = Character::new(actor);
    let physics = Physics::new();
    let slab = physics.add(
        &mut world,
        Vec3::new(1., 0.1, 0.),
        RigidBody::fixed(Vec3::new(1., 0.2, 1.)),
    );
    let wall = physics.add(
        &mut world,
        Vec3::new(2., 1., 0.),
        RigidBody::fixed(Vec3::new(1., 2., 1.)),
    );
    let mut input = Input::default();
    input.set(Action::Right, true);
    for _ in 0..50 {
        character.step_on(&mut world, &input, &physics).unwrap();
    }
    let m = character.step_on(&mut world, &input, &physics).unwrap();
    assert_eq!(m.blocked_by, Some(wall));
    assert_eq!(m.position.y, 0.2);
    assert_eq!(world.position(actor), Some(m.position));
    world.despawn(slab);
    world.despawn(wall);
    let mut landed = false;
    for _ in 0..20 {
        landed |= character
            .step_on(&mut world, &input, &physics)
            .unwrap()
            .landed;
    }
    assert!(landed);
    assert!(world.position(actor).unwrap().x > 2.);
}

#[test]
fn joint_fade_blends_rotation_translation_scale_and_clocks() {
    use crate::Quat;
    let mut state = AnimationState::new(false);
    state.advance(0.5);
    state.transition(true, 1.);
    state.advance(0.5);
    let mut times = [0.; 2];
    let pose = state.sample_joint(|next, time| {
        times[usize::from(next)] = time;
        if next {
            JointPose {
                translation: Vec3::X * 4.,
                rotation: Quat::from_rotation_y(1.),
                scale: Vec3::splat(2.),
            }
        } else {
            JointPose::default()
        }
    });
    assert_eq!(times, [1., 0.5]);
    assert_eq!(pose.translation, Vec3::X * 2.);
    assert_eq!(pose.scale, Vec3::splat(1.5));
    assert!(pose.rotation.dot(Quat::from_rotation_y(0.5)) > 0.99999);
    assert!(pose.matrix().is_finite());
}

#[test]
fn pcm_preserves_tick_spacing_stereo_and_block_boundaries() {
    let mut mixer = SoundMixer::new(120, 2);
    assert!(mixer.register(1, [f32::NAN]).is_err());
    mixer.register(1, [1., -1., 0.5]).unwrap();
    let mut events = SoundEvents::default();
    events.emit(1, Vec3::X, 0);
    events.emit(1, -Vec3::X, 1);
    events.emit(2, -Vec3::X, 2);
    assert_eq!(mixer.enqueue(&mut events, Vec3::ZERO), 2);
    let mut first = [[1.; 2]; 2];
    let mut rest = [[1.; 2]; 4];
    assert_eq!(mixer.mix(&mut first), 2);
    assert_eq!(mixer.mix(&mut rest), 0);
    assert_eq!(first, [[0., 0.5], [0., -0.5]]);
    assert_eq!(rest, [[0.5, 0.25], [-0.5, 0.], [0.25, 0.], [0., 0.]]);
}

#[test]
fn mixer_voice_budget_replacement_reset_and_clipping() {
    let mut mixer = SoundMixer::new(48000, 2);
    mixer.register("a", [1.; 3]).unwrap();
    let mut pending = SoundEvents::default();
    pending.emit("a", Vec3::X, 3);
    for _ in 0..2 {
        pending.emit("a", Vec3::ZERO, 0);
    }
    mixer.enqueue(&mut pending, Vec3::ZERO);
    mixer.register("a", [0.2]).unwrap();
    let mut out = [[0.; 2]; 2];
    assert_eq!(mixer.mix(&mut out), 2);
    assert_eq!(out, [[1.; 2]; 2]);
    mixer.reset();
    assert_eq!(mixer.mix(&mut out), 0);
    assert_eq!(out, [[0.; 2]; 2]);
}

#[test]
fn wedged_body_reports_saturation_without_corrupting_state() {
    let mut physics = Physics::new();
    let mut world = World::new([-2.; 2], [2.; 2]);
    let id = physics.add(&mut world, Vec3::Y * 0.5, RigidBody::cube(1.));
    let ceiling = physics.add(&mut world, Vec3::Y * 1.3, RigidBody::fixed(Vec3::ONE));
    physics.step(&mut world);
    assert!(physics.saturated());
    assert!(world.position(id).unwrap().is_finite());
    assert!(world.get::<RigidBody>(id).unwrap().velocity().is_finite());
    world.despawn(ceiling);
    physics.step(&mut world);
    assert!(!physics.saturated());
}
