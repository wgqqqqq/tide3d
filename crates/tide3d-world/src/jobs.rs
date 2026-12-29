//! Ordered fixed-step systems with independent, scoped batches within a system.
use crate::{HZ, World};

/// Execution policy for independent rows. The caller works alongside any
/// helpers. Wasm and hosts without worker threads always use the caller.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Jobs {
    workers: usize,
    grain: usize,
}

impl Default for Jobs {
    fn default() -> Self {
        Self::auto()
    }
}

impl Jobs {
    pub fn auto() -> Self {
        Self::new(usize::MAX)
    }

    /// Limit participation to the requested count and available parallelism.
    /// Zero is equivalent to one. Construct once outside the frame loop.
    pub fn new(workers: usize) -> Self {
        #[cfg(target_family = "wasm")]
        let limit = 1;
        #[cfg(not(target_family = "wasm"))]
        let limit = std::thread::available_parallelism().map_or(1, usize::from);
        Self {
            workers: workers.clamp(1, limit),
            ..Self::serial()
        }
    }

    pub const fn serial() -> Self {
        Self {
            workers: 1,
            grain: 2048,
        }
    }

    /// Minimum rows per participant. The default avoids spawning for small tables.
    pub fn with_grain(mut self, rows: usize) -> Self {
        self.grain = rows.max(1);
        self
    }

    pub fn workers(self) -> usize {
        self.workers
    }

    /// Pair each disjoint chunk with its own reusable scratch state. The callback
    /// receives the chunk index, including a possible short final chunk. Shares
    /// the native simulation pool and falls back to the caller on Web.
    /// Panics if width is zero or there is not exactly one state per chunk.
    pub fn shared_chunks<T: Send, S: Send>(
        rows: &mut [T],
        width: usize,
        states: &mut [S],
        visit: impl Fn(usize, &mut [T], &mut S) + Sync + Send,
    ) {
        assert_eq!(rows.len().div_ceil(width), states.len());
        #[cfg(not(target_family = "wasm"))]
        if states.len() > 1
            && let Some(pool) = crate::network::regions::schedule::pool()
        {
            use rayon::prelude::*;
            pool.install(|| {
                rows.par_chunks_mut(width)
                    .zip(states.par_iter_mut())
                    .enumerate()
                    .for_each(|(block, (rows, state))| visit(block, rows, state));
            });
            return;
        }
        for (i, (rows, state)) in rows.chunks_mut(width).zip(states).enumerate() {
            visit(i, rows, state);
        }
    }

    /// Visit each row exactly once with its original dense index. All jobs
    /// finish before this returns. Scheduling order is unspecified. Assign
    /// results to the row itself and collect any events in a later ordered pass.
    pub fn for_each<T: Send>(self, rows: &mut [T], visit: impl Fn(usize, &mut T) + Sync) {
        let run = |offset: usize, slice: &mut [T]| {
            for (i, row) in slice.iter_mut().enumerate() {
                visit(offset + i, row);
            }
        };
        #[cfg(not(target_family = "wasm"))]
        {
            let n = self.workers.min(rows.len() / self.grain);
            if n > 1 {
                // Only claiming chunks takes a lock. The scoped borrow guarantees
                // disjoint writers and lets systems read neighboring columns.
                let width = rows.len().div_ceil(n);
                let chunks = std::sync::Mutex::new(rows.chunks_mut(width).enumerate());
                let drain = || loop {
                    let next = chunks.lock().unwrap().next();
                    let Some((i, chunk)) = next else {
                        break;
                    };
                    run(i * width, chunk);
                };
                std::thread::scope(|scope| {
                    for _ in 1..n {
                        if std::thread::Builder::new()
                            .spawn_scoped(scope, drain)
                            .is_err()
                        {
                            // The caller and any already started helpers take the rest.
                            break;
                        }
                    }
                    drain();
                });
                return;
            }
        }
        run(0, rows);
    }
}

/// The logical simulation time and the execution policy for one system.
#[derive(Clone, Copy, Debug)]
pub struct Tick {
    /// Starts at one.
    pub tick: u64,
    /// Fixed interval in seconds.
    pub delta: f32,
    pub jobs: Jobs,
}

type System = Box<dyn FnMut(&mut World, Tick)>;

/// A list of systems in registration order. Each system may dispatch
/// independent row jobs. A later system sees all earlier writes.
///
/// ```
/// use tide3d_world::{World, Vec3, Shape, Jobs, Schedule};
/// struct Velocity(Vec3);
/// let mut world=World::new([-10.;2],[10.;2]);
/// let player=world.spawn(Vec3::ZERO,Shape::Actor);
/// world.insert(player,Velocity(Vec3::X));
/// let mut systems=Schedule::new(Jobs::auto());
/// systems.add(|w,step| {
///     w.update_actors::<Velocity>(step.jobs,|_,p,v|p+v.0*step.delta);
/// });
/// systems.run(&mut world);
/// assert!(world.position(player).unwrap().x>0.);
/// ```
#[derive(Default)]
pub struct Schedule {
    jobs: Jobs,
    tick: u64,
    systems: Vec<System>,
}

impl Schedule {
    pub fn new(jobs: Jobs) -> Self {
        Self {
            jobs,
            tick: 0,
            systems: Vec::new(),
        }
    }
    pub fn add(&mut self, system: impl FnMut(&mut World, Tick) + 'static) -> &mut Self {
        self.systems.push(Box::new(system));
        self
    }

    /// Run exactly one 60 Hz step. Call this from Game::fixed_update or once
    /// per tick returned by FixedClock. The schedule does not sample wall time.
    pub fn run(&mut self, world: &mut World) {
        self.tick = self.tick.checked_add(1).expect("schedule tick overflow");
        let step = Tick {
            tick: self.tick,
            delta: 1. / HZ,
            jobs: self.jobs,
        };
        for system in &mut self.systems {
            system(world, step);
        }
    }

    pub fn tick(&self) -> u64 {
        self.tick
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Shape, Vec3};

    #[test]
    fn row_index_and_tail_are_preserved() {
        assert_eq!(Jobs::new(0).workers(), 1);
        for size in [0, 1, 2, 11, 4096, 65539] {
            let mut data = vec![0usize; size];
            Jobs::new(4)
                .with_grain(0)
                .for_each(&mut data, |i, row| *row += i + 1);
            assert!(data.into_iter().eq(1..=size));
        }
    }

    #[test]
    fn ordered_systems_publish_before_the_next_run_and_match_serial_bits() {
        let replay = |jobs: Jobs| {
            let mut w = World::new([-100.; 2], [100.; 2]);
            let ids: Vec<_> = (0..1091)
                .map(|i| {
                    let actor = w.spawn(Vec3::ZERO, Shape::Actor);
                    w.insert(actor, i as f32 * 0.005);
                    actor
                })
                .collect();
            let mut schedule = Schedule::new(jobs);
            schedule
                .add(|w, t| {
                    w.for_each_mut::<f32>(t.jobs, |_, speed| *speed += t.tick as f32);
                })
                .add(|w, t| {
                    w.update_actors::<f32>(t.jobs, |_, p, speed| p + *speed * t.delta * Vec3::X);
                });
            for _ in 0..8 {
                schedule.run(&mut w);
            }
            assert_eq!(schedule.tick(), 8);
            let positions = ids
                .into_iter()
                .map(|e| w.position(e).unwrap().x)
                .collect::<Vec<_>>();
            assert!((positions[0] - 2.).abs() < 1e-5);
            positions.into_iter().map(f32::to_bits).collect::<Vec<_>>()
        };
        assert_eq!(replay(Jobs::new(4).with_grain(128)), replay(Jobs::serial()));
    }
}
