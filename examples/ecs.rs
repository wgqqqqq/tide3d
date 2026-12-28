//! cargo run --release --locked --example ecs
//! A CPU simulation with one steering and one movement system. Verify every
//! actor outside timing and alternate measurement order across ticks.
use serde_json::json;
use std::{
    sync::{Arc, Mutex},
    thread::ThreadId,
    time::Instant,
};
use tide3d::world::{HZ, Jobs, Schedule, Shape, Vec3, World};

const COUNT: usize = 100_000;
const WARMUP: usize = 8;
const FRAMES: usize = 96;

struct Velocity(Vec3);
struct Turn {
    phase: f32,
    rate: f32,
    speed: f32,
    probe: bool,
}

struct Simulation {
    world: World,
    systems: Schedule,
    participants: Arc<Mutex<Vec<ThreadId>>>,
    elapsed: Vec<f64>,
}

fn origin(i: usize) -> Vec3 {
    Vec3::new((i % 400) as f32 - 200., 0., (i / 400) as f32 - 125.)
}

impl Simulation {
    fn new(jobs: Jobs) -> Self {
        let mut world = World::new([-300.; 2], [300.; 2]);
        for i in 0..COUNT {
            let actor = world.spawn(origin(i), Shape::Actor);
            world.insert(actor, Velocity(Vec3::ZERO));
            world.insert(
                actor,
                Turn {
                    phase: (i % 701) as f32 * 0.009,
                    rate: (i % 173) as f32 * 0.013 - 1.1,
                    speed: 1. + (i % 193) as f32 * 0.04,
                    probe: i.is_multiple_of(128),
                },
            );
        }
        let participants = Arc::new(Mutex::new(Vec::new()));
        let seen = participants.clone();
        let mut systems = Schedule::new(jobs);
        systems
            .add(move |world, step| {
                let time = step.tick as f32 * step.delta;
                world.for_each_pair::<Velocity, Turn>(step.jobs, |_, velocity, turn| {
                    // Count distinct threads observed on the first warmup step.
                    if step.tick == 1 && turn.probe {
                        let id = std::thread::current().id();
                        let mut ids = seen.lock().unwrap();
                        if !ids.contains(&id) {
                            ids.push(id);
                        }
                    }
                    let (s, c) = (turn.phase + time * turn.rate).sin_cos();
                    velocity.0 = Vec3::new(c, 0., s) * turn.speed;
                });
            })
            .add(|world, step| {
                world.update_actors::<Velocity>(step.jobs, |_, p, v| p + v.0 * step.delta);
            });
        Self {
            world,
            systems,
            participants,
            elapsed: Vec::with_capacity(FRAMES),
        }
    }

    fn step(&mut self, record: bool) {
        let start = Instant::now();
        self.systems.run(&mut self.world);
        let ms = start.elapsed().as_secs_f64() * 1000.;
        if record {
            self.elapsed.push(ms);
        }
    }

    fn compare(&self, other: &Self, final_step: bool) {
        let a = self.world.query::<Velocity>();
        let b = other.world.query::<Velocity>();
        assert_eq!((a.len(), b.len()), (COUNT, COUNT));
        let bits = |v: Vec3| v.to_array().map(f32::to_bits);
        for (i, ((e, v), (f, w))) in a.zip(b).enumerate() {
            let p = self.world.position(e).unwrap();
            let q = other.world.position(f).unwrap();
            assert_eq!(bits(v.0), bits(w.0), "velocity at row {i}");
            assert_eq!(bits(p), bits(q), "position at row {i}");
            if final_step {
                assert!(p.distance(origin(i)) > 0.1);
            }
        }
    }

    fn report(&self) -> serde_json::Value {
        let mut sorted = self.elapsed.clone();
        sorted.sort_unstable_by(f64::total_cmp);
        let percentile = |q: usize| sorted[(sorted.len() * q).div_ceil(100) - 1];
        json!({"threads_seen_during_first_steering_step": self.participants.lock().unwrap().len(),
            "p50_ms":percentile(50),"p95_ms":percentile(95)})
    }
}

fn main() {
    let jobs = Jobs::new(4);
    let mut reference = Simulation::new(Jobs::serial());
    let mut batched = Simulation::new(jobs);
    for tick in 0..WARMUP + FRAMES {
        let timed = tick >= WARMUP;
        if tick % 2 == 0 {
            reference.step(timed);
            batched.step(timed);
        } else {
            batched.step(timed);
            reference.step(timed);
        }
        reference.compare(&batched, tick + 1 == WARMUP + FRAMES);
    }
    println!(
        "{}",
        serde_json::to_string_pretty(&json!({
            "os":std::env::consts::OS,"arch":std::env::consts::ARCH,
            "actors":COUNT,"systems":["steer","move"],"hz":HZ,"warmup_ticks":WARMUP,
            "measured_ticks":FRAMES,"serial":reference.report(),"batched":batched.report(),
            "worker_limit":jobs.workers(),"compared_actor_steps":COUNT*(WARMUP+FRAMES),
            "mismatches":0,"actors_moved":COUNT
        }))
        .unwrap()
    );
}
