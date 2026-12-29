//! Wall time only selects how independent jobs run. It never affects the
//! number or order of simulation steps, region state, or exported IDs.
use rayon::ThreadPool;
use std::{
    sync::{
        Mutex, OnceLock,
        atomic::{AtomicUsize, Ordering::Relaxed},
    },
    time::Instant,
};

#[derive(Clone, Copy)]
struct Policy {
    workers: usize,
    adaptive: bool,
    threshold: usize,
}

impl Policy {
    fn new(request: &str, available: usize, mobile: bool) -> Self {
        // Leave room for the renderer and host UI. A fixed worker request
        // bypasses timing probes, but never exceeds available parallelism.
        let fixed = match request {
            "1" => Some(1),
            "2" => Some(2),
            "4" => Some(4),
            "6" => Some(6),
            _ => None,
        };
        let automatic = if mobile {
            (available / 2).min(4)
        } else {
            available.saturating_sub(2).min(6)
        };
        Self {
            workers: fixed.unwrap_or(automatic).min(available).max(1),
            adaptive: fixed.is_none(),
            threshold: match (fixed, mobile) {
                (Some(_), _) => 4096,
                (None, true) => 32768,
                (None, false) => 16384,
            },
        }
    }

    fn limit(self, regions: usize, work: usize) -> usize {
        if work < self.threshold {
            1
        } else {
            self.workers.min(regions).max(1)
        }
    }
}

fn policy() -> Policy {
    static POLICY: OnceLock<Policy> = OnceLock::new();
    *POLICY.get_or_init(|| {
        Policy::new(
            &std::env::var("TIDE_WORLD_WORKERS").unwrap_or_default(),
            crate::Jobs::auto().workers(),
            cfg!(any(target_os = "android", target_os = "ios")),
        )
    })
}

pub(crate) fn pool() -> Option<&'static ThreadPool> {
    static POOL: OnceLock<Option<ThreadPool>> = OnceLock::new();
    POOL.get_or_init(|| {
        let n = policy().workers;
        if n == 1 {
            return None;
        }
        rayon::ThreadPoolBuilder::new()
            .num_threads(n)
            .thread_name(|i| format!("tide-world-{i}"))
            .build()
            .ok()
    })
    .as_ref()
}

// Compare three pairs of real calls per 256 eligible jobs. Ignore cold
// startup, tolerate occasional OS stalls and avoid repeatedly changing
// scheduling for a marginal gain. No duplicate simulation or dummy calls.
struct Samples {
    next: u8,
    parallel: bool,
    times: [[u64; 3]; 2],
}
impl Default for Samples {
    fn default() -> Self {
        Self {
            next: 0,
            parallel: true,
            times: [[0; 3]; 2],
        }
    }
}
impl Samples {
    fn select(&mut self) -> (bool, Option<usize>) {
        let slot = self.next;
        self.next = slot.wrapping_add(1);
        if (4..10).contains(&slot) {
            (slot.is_multiple_of(2), Some((slot as usize - 4) / 2))
        } else {
            (self.parallel, None)
        }
    }
    fn record(&mut self, parallel: bool, pair: usize, ns: u64) {
        self.times[usize::from(parallel)][pair] = ns;
        if !parallel && pair == 2 {
            let [serial, threaded] = self.times.map(|mut samples| {
                samples.sort_unstable();
                samples[1]
            });
            if serial > 0 && threaded > 0 {
                let limit = if self.parallel {
                    serial
                } else {
                    serial - serial / 10
                };
                self.parallel = threaded < limit;
            }
        }
    }
}

#[derive(Clone, Copy)]
pub(super) enum Job {
    Advance(usize),
    Export(usize),
    Fused(usize),
}

impl Job {
    fn slot(self) -> usize {
        match self {
            Job::Advance(1) => 0,
            Job::Advance(_) => 1,
            Job::Export(0..=16) => 2,
            Job::Export(_) => 3,
            Job::Fused(1) => 4,
            Job::Fused(_) => 5,
        }
    }
}

#[derive(Default)]
pub(super) struct Schedule {
    // Single steps, catch-up batches and exports amortize scheduling
    // differently. Never hold a lock across work or user callbacks.
    samples: [Mutex<Samples>; 6],
    last_step: AtomicUsize,
    last_export: AtomicUsize,
}

impl Schedule {
    pub(super) fn last_step(&self, regions: usize, work: usize) -> usize {
        match self.last_step.load(Relaxed) {
            0 => policy().limit(regions, work),
            n => n,
        }
    }
    pub(super) fn last_export(&self) -> usize {
        self.last_export.load(Relaxed).max(1)
    }
    pub(super) fn limit(&self, regions: usize) -> usize {
        policy().workers.min(regions).max(1)
    }
    pub(super) fn local(&self) {
        self.last_export.store(1, Relaxed);
    }

    // The process pool is lazy: a
    // simulation that stays serial never pays thread creation costs.
    pub(super) fn run<T>(
        &self,
        regions: usize,
        agents: usize,
        job: Job,
        f: impl FnOnce(Option<&'static ThreadPool>) -> T,
    ) -> T {
        let p = policy();
        let count = match job {
            Job::Advance(count) | Job::Fused(count) => count,
            Job::Export(_) => 1,
        };
        let record = |workers| {
            if !matches!(job, Job::Export(_)) {
                self.last_step.store(workers, Relaxed);
            }
            if !matches!(job, Job::Advance(_)) {
                self.last_export.store(workers, Relaxed);
            }
        };
        let work = agents * count;
        let limit = p.limit(regions, work);
        let Some(pool) = (limit > 1).then(pool).flatten() else {
            record(1);
            return f(None);
        };
        // Never inject a long serial catch-up into a frame for calibration.
        if !p.adaptive || work > 262_144 {
            record(limit);
            return f(Some(pool));
        }
        let samples = &self.samples[job.slot()];
        let (parallel, pair) = samples.lock().unwrap().select();
        record(if parallel { limit } else { 1 });
        let start = pair.map(|_| Instant::now());
        let answer = f(parallel.then_some(pool));
        if let (Some(start), Some(pair)) = (start, pair) {
            let ns = start.elapsed().as_nanos() as u64 / count as u64;
            samples.lock().unwrap().record(parallel, pair, ns);
        }
        answer
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn caps_workers_and_excludes_small_jobs() {
        for (request, expected) in [("1", 1), ("2", 2), ("4", 4), ("6", 6)] {
            let p = Policy::new(request, 10, true);
            assert_eq!(p.limit(100, 10_000), expected);
            assert_eq!(p.limit(100, 100), 1);
            assert!(!p.adaptive);
        }
        assert_eq!(Policy::new("6", 3, false).workers, 3);
        assert_eq!(Policy::new("6", 10, false).limit(1, 100_000), 1);
        assert_eq!(Policy::new("auto", 1, true).workers, 1);
        assert_eq!(Policy::new("auto", 6, true).workers, 3);
        assert_eq!(Policy::new("auto", 10, false).workers, 6);
        for mobile in [true, false] {
            let p = Policy::new("invalid", 10, mobile);
            assert!(p.adaptive);
            assert_eq!(p.limit(100, 10_000), 1);
            assert!(p.limit(100, 60_000) > 1);
        }
    }

    #[test]
    fn slow_parallelism_backs_off_then_recovers_without_chasing_an_outlier() {
        let mut samples = Samples::default();
        for (serial, threaded, expected) in
            [(1000, 1300, false), (1000, 950, false), (1000, 640, true)]
        {
            let mut probes = 0;
            for _ in 0..256 {
                let (parallel, pair) = samples.select();
                if let Some(pair) = pair {
                    probes += 1;
                    let time = match (parallel, pair) {
                        (true, 0) => 999_999,
                        (true, _) => threaded,
                        _ => serial,
                    };
                    samples.record(parallel, pair, time);
                }
            }
            assert_eq!(probes, 6);
            assert_eq!(samples.parallel, expected);
        }
    }
}
