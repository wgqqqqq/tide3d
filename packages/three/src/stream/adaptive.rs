//! Select a lossless upload encoding per retained batch. Only sample real
//! submissions. No duplicated simulation, queue wait, query or readback.
use super::Mode;

const METHODS: [Mode; 3] = [Mode::Full, Mode::Delta, Mode::Motion];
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
    trials: [Trial; 3],
    winner: Option<Mode>,
}

impl Policy {
    pub(super) fn select(&mut self, count: usize) -> (Mode, bool) {
        // Small fluctuations in the selected set should not restart training.
        if self.count.abs_diff(count) > self.count / 4 || self.index >= PERIOD {
            *self = Self {
                count,
                ..Self::default()
            };
        }
        if let Some(mode) = self.winner {
            return (mode, false);
        }
        // Skip initial allocation and the first update of each encoding,
        // including the predictor's seed frame.
        (METHODS[self.index.saturating_sub(1) / (SAMPLES + 1)], true)
    }

    pub(super) fn record(&mut self, nanos: u64, bytes: usize) {
        let i = self.index;
        self.index += 1;
        if self.winner.is_some() || i == 0 {
            return;
        }
        let sample = (i - 1) % (SAMPLES + 1);
        if sample == 0 {
            return;
        }
        let trial = &mut self.trials[(i - 1) / (SAMPLES + 1)];
        trial.times[sample - 1] = nanos;
        trial.bytes = trial.bytes.saturating_add(bytes);
        if i != METHODS.len() * (SAMPLES + 1) {
            return;
        }
        let medians = self.trials.each_mut().map(|trial| {
            trial.times.sort_unstable();
            trial.times[SAMPLES / 2]
        });
        let fastest = *medians.iter().min().unwrap();
        // Prefer smaller writes when within the CPU noise budget.
        let budget = fastest.saturating_add((fastest / 8).max(20_000));
        let best = (0..METHODS.len())
            .filter(|&j| medians[j] <= budget)
            .min_by_key(|&j| (self.trials[j].bytes, medians[j]))
            .unwrap();
        self.winner = Some(METHODS[best]);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn train(costs: [u64; 3], sizes: [usize; 3]) -> Policy {
        let mut p = Policy::default();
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
