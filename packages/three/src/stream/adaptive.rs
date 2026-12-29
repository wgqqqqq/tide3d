//! Select a lossless upload encoding per retained batch. Only sample real
//! submissions. No duplicated simulation, queue wait, query or readback.
use super::Mode;

const METHODS: [Mode; 4] = [Mode::Full, Mode::Delta, Mode::Motion, Mode::Parallel];
const SAMPLES: usize = 5;
const PERIOD: usize = 512;

#[derive(Default)]
struct Trial {
    times: [u64; SAMPLES],
    bytes: usize,
}

#[derive(Default)]
pub(super) struct Policy {
    count: usize,
    index: usize,
    trials: [Trial; 4],
    // Movement can change radically after warm-up (e.g. lane turns).
    // Compare three real updates on each path once before the next epoch.
    refresh: [Trial; 2],
    observed: usize,
    previous: bool,
    winner: Option<Mode>,
}

impl Policy {
    pub(super) fn new(previous: bool) -> Self {
        Self {
            previous,
            ..Self::default()
        }
    }
    fn samples(&self) -> usize {
        if self.previous { SAMPLES } else { 3 }
    }
    pub(super) fn select(&mut self, count: usize) -> (Mode, bool) {
        // Small fluctuations in the selected set should not restart training.
        if self.count.abs_diff(count) > self.count / 4 || self.index >= PERIOD {
            *self = Self {
                count,
                ..Self::new(self.previous)
            };
        }
        if let Some(mode) = self.winner {
            if (3..6).contains(&self.observed) {
                return (Mode::Parallel, true);
            }
            return (mode, false);
        }
        // Skip initial allocation and the first update of each encoding,
        // including the predictor's seed frame.
        (
            METHODS[self.index.saturating_sub(1) / (self.samples() + 1)],
            true,
        )
    }

    fn compare_packed(&mut self, bytes: usize, nanos: u64) {
        // Do not disturb a successful prediction or a sparse update. Only
        // challenge sustained packets larger than the packed token prefix.
        let prefix = (self.count + self.count.div_ceil(2048)) * 4;
        if self.observed < 3 && bytes <= prefix {
            self.observed = 0;
            self.refresh[0] = Trial::default();
            return;
        }
        let trial = &mut self.refresh[self.observed / 3];
        trial.times[self.observed % 3] = nanos;
        trial.bytes = trial.bytes.saturating_add(bytes);
        self.observed += 1;
        if self.observed == 6 {
            let [base, packed] = &mut self.refresh;
            base.times[..3].sort_unstable();
            packed.times[..3].sort_unstable();
            let saved = base.bytes.saturating_sub(packed.bytes) / 3;
            let cost = base.times[1];
            let limit = cost
                .saturating_add((cost / 8).max(20_000))
                .saturating_add((saved as u64 / 4).min(250_000));
            if saved > 0 && packed.times[1] <= limit {
                self.winner = Some(Mode::Parallel);
            }
        }
    }

    pub(super) fn record(&mut self, nanos: u64, bytes: usize) {
        let i = self.index;
        self.index += 1;
        if let Some(mode) = self.winner {
            if !self.previous && mode != Mode::Parallel && self.observed < 6 {
                self.compare_packed(bytes, nanos);
            }
            return;
        }
        if i == 0 {
            return;
        }
        let samples = self.samples();
        let candidates = if self.previous { 3 } else { METHODS.len() };
        let sample = (i - 1) % (samples + 1);
        if sample == 0 {
            return;
        }
        let trial = &mut self.trials[(i - 1) / (samples + 1)];
        trial.times[sample - 1] = nanos;
        trial.bytes = trial.bytes.saturating_add(bytes);
        if i != candidates * (samples + 1) {
            return;
        }
        let medians = self.trials.each_mut().map(|trial| {
            trial.times[..samples].sort_unstable();
            trial.times[samples / 2]
        });
        let fastest = *medians[..candidates].iter().min().unwrap();
        let full = self.trials[0].bytes;
        // Prefer smaller writes when within the CPU noise budget.
        let budget = fastest.saturating_add((fastest / 8).max(20_000));
        // In the default policy allow at most 0.25 ms of extra CPU work
        // for reducing writes, priced at 4 GB/s. This is a cost preference,
        // not an estimate of device-specific DRAM bandwidth.
        let best = (0..candidates)
            .filter(|&j| {
                let saved = full.saturating_sub(self.trials[j].bytes) / samples;
                let allowance = if self.previous {
                    0
                } else {
                    (saved as u64 / 4).min(250_000)
                };
                medians[j] <= budget.saturating_add(allowance)
            })
            .min_by_key(|&j| (self.trials[j].bytes, medians[j]))
            .unwrap();
        self.winner = Some(METHODS[best]);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn train(costs: [u64; 3], sizes: [usize; 3]) -> Policy {
        let mut p = Policy::new(true);
        for i in 0..19 {
            let (method, training) = p.select(50_000);
            assert!(training);
            let j = METHODS.iter().position(|&m| m == method).unwrap();
            // Cold allocations and a single scheduling outlier per candidate.
            p.record(
                if i == 0 || (i - 1) % 6 <= 1 {
                    u64::MAX
                } else {
                    costs[j]
                },
                sizes[j],
            );
        }
        p
    }

    #[test]
    fn balances_bytes_with_a_bounded_cpu_cost() {
        for (cost, expected) in [(300_000, Mode::Parallel), (500_000, Mode::Full)] {
            let mut p = Policy::default();
            for _ in 0..17 {
                let (mode, probing) = p.select(100_000);
                assert!(probing);
                match mode {
                    Mode::Full => p.record(180_000, 1_600_000),
                    Mode::Parallel => p.record(cost, 600_000),
                    _ => p.record(500_000, 900_000),
                }
            }
            assert_eq!(p.select(100_000), (expected, false));
        }
    }

    #[test]
    fn prediction_losing_its_advantage_rechecks_packed_once() {
        for (nanos, expected) in [(180_000, Mode::Parallel), (600_000, Mode::Motion)] {
            let mut p = Policy::default();
            for _ in 0..17 {
                let (m, _) = p.select(100_000);
                p.record(200_000, if m == Mode::Motion { 0 } else { 1_600_000 });
            }
            for n in [900_000, 800_000, 0, 820_000, 810_000, 800_000] {
                assert_eq!(p.select(100_000), (Mode::Motion, false));
                p.record(210_000, n);
            }
            for _ in 0..3 {
                assert_eq!(p.select(100_000), (Mode::Parallel, true));
                p.record(nanos, 670_000);
            }
            for _ in 0..20 {
                assert_eq!(p.select(100_000), (expected, false));
                p.record(200_000, 900_000);
            }
        }
    }

    #[test]
    fn reduces_bytes_only_within_budget() {
        let bytes = [800_000, 400_000, 0];
        for (costs, expected) in [
            ([200_000, 250_000, 300_000], Mode::Full),
            ([200_000, 224_000, 230_000], Mode::Delta),
            ([10_000, 20_000, 29_000], Mode::Motion),
        ] {
            let mut p = train(costs, bytes);
            assert_eq!(p.select(50_010), (expected, false));
            assert_eq!(p.select(100_000), (Mode::Full, true));
        }
    }

    #[test]
    fn ties_keep_the_simple_path_and_periodically_resample() {
        let mut p = train([1; 3], [0; 3]);
        for _ in 19..PERIOD {
            assert_eq!(p.select(50_000), (Mode::Full, false));
            p.record(1, 0);
        }
        assert_eq!(p.select(50_000), (Mode::Full, true));
    }
}
