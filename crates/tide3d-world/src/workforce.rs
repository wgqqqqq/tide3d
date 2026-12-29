//! Fixed-step assignment of arbitrary roles. A plan defines the qualified
//! tasks in priority order for each worker, optional partners and shift policy.
//! The production component owns its staffing rules and numeric wire format.
mod production;
pub use production::ProductionCrew;
use serde::{Deserialize, Serialize};

const MAX_COUNT: usize = 65_536;

/// A worker can only fill tasks in this list, even when following a partner.
#[derive(Clone, Debug, Serialize)]
pub struct Worker {
    pub preference: Vec<u8>,
    pub stamina: u8,
}

/// All durations are measured in simulation ticks. The worker index is the
/// stable identifier. Pairs must be disjoint but need not be neighbours.
#[derive(Clone, Debug, Serialize)]
pub struct Schedule {
    pub workers: Vec<Worker>,
    pub pairs: Vec<[usize; 2]>,
    pub interval: u8,
    pub rested: u8,
    pub recovery: u8,
    pub trust_limit: u8,
    pub follow_at: u8,
}

impl Schedule {
    fn validate<const N: usize>(&self) -> Result<(), String> {
        if !(1..=255).contains(&N)
            || !(1..=MAX_COUNT).contains(&self.workers.len())
            || self.interval == 0
            || self.rested < self.interval
            || self.recovery == 0
            || self.follow_at == 0
            || self.follow_at > self.trust_limit
            || self.pairs.len() > self.workers.len() / 2
        {
            return Err("Invalid workforce schedule".into());
        }
        for profile in &self.workers {
            let mut seen = [false; N];
            if profile.stamina < self.rested
                || profile.preference.is_empty()
                || profile.preference.iter().any(|&job| {
                    let i = usize::from(job);
                    i >= N || std::mem::replace(&mut seen[i], true)
                })
            {
                return Err("Invalid worker preference or stamina".into());
            }
        }
        let mut paired = vec![false; self.workers.len()];
        for &index in self.pairs.iter().flatten() {
            if index >= paired.len() || std::mem::replace(&mut paired[index], true) {
                return Err("Invalid workforce pairing".into());
            }
        }
        Ok(())
    }

    // Recompute once on creation. Keep immutable policies out of saves while
    // refusing a checkpoint under different preferences, shifts or partners.
    fn fingerprint(&self) -> u64 {
        serde_json::to_vec(self)
            .expect("integer schedule")
            .iter()
            .fold(0xcbf29ce484222325, |h, &b| {
                (h ^ u64::from(b)).wrapping_mul(0x100000001b3)
            })
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct State {
    version: u8,
    plan: u64,
    tick: u64,
    last_decision: u64,
    needs: Vec<bool>,
    changes: u64,
    cooperations: u64,
    decisions: u64,
    workers: Vec<[u8; 2]>, // [assignment or N when idle, remaining stamina]
    bonds: Vec<u8>,
}

/// The number of tasks belongs to the caller. Stable task slots start at 0.
pub struct Workforce<const N: usize> {
    plan: Schedule,
    state: State,
    follow: Vec<u8>,
    totals: [u32; N],
    idle: u32,
    waiting: u32,
    trust: u32,
}

impl<const N: usize> Workforce<N> {
    const IDLE: u8 = N as u8;

    pub fn new(plan: Schedule) -> Result<Self, String> {
        plan.validate::<N>()?;
        let n = plan.workers.len();
        let state = State {
            version: 2,
            plan: plan.fingerprint(),
            tick: 0,
            last_decision: 0,
            needs: vec![false; N],
            changes: 0,
            cooperations: 0,
            decisions: 0,
            workers: plan
                .workers
                .iter()
                .map(|p| [Self::IDLE, p.stamina])
                .collect(),
            bonds: vec![0; plan.pairs.len()],
        };
        let mut world = Self {
            plan,
            state,
            follow: vec![Self::IDLE; n],
            totals: [0; N],
            idle: 0,
            waiting: 0,
            trust: 0,
        };
        world.summarize();
        Ok(world)
    }

    /// Validate the entire checkpoint before replacing the active state.
    pub fn restore(&mut self, saved: &str) -> Result<(), String> {
        let bad = "Invalid workforce checkpoint";
        let state: State = serde_json::from_str(saved).map_err(|_| bad)?;
        let count = self.plan.workers.len() as u64;
        if state.version != 2
            || state.plan != self.state.plan
            || state.needs.len() != N
            || state.workers.len() != self.plan.workers.len()
            || state.bonds.len() != self.plan.pairs.len()
            || state
                .bonds
                .iter()
                .any(|&trust| trust > self.plan.trust_limit)
            || state.tick < state.last_decision
            || state.tick - state.last_decision >= u64::from(self.plan.interval)
            || (state.tick != 0 && state.last_decision == 0)
            || [state.tick, state.decisions, state.cooperations]
                .iter()
                .any(|&v| v >= 1 << 53)
            || state.changes > state.decisions
            || state.decisions > state.tick.saturating_mul(count)
            || !state.decisions.is_multiple_of(count)
            || state.cooperations > state.tick.saturating_mul(self.plan.pairs.len() as u64)
            || state
                .workers
                .iter()
                .zip(&self.plan.workers)
                .any(|(&[job, energy], profile)| {
                    energy > profile.stamina
                        || job > Self::IDLE
                        || (job != Self::IDLE
                            && (!state.needs[job as usize]
                                || energy < self.plan.interval
                                || !profile.preference.contains(&job)))
                })
        {
            return Err(bad.into());
        }
        self.state = state;
        self.summarize();
        Ok(())
    }

    pub fn tick(&self) -> u64 {
        self.state.tick
    }
    pub fn staffing(&self) -> [u32; N] {
        self.totals
    }
    pub fn idle(&self) -> u32 {
        self.idle
    }
    pub fn assignments(&self) -> impl ExactSizeIterator<Item = Option<u8>> + '_ {
        self.state
            .workers
            .iter()
            .map(|&[job, _]| (job != Self::IDLE).then_some(job))
    }

    /// Return true when assignments were reconsidered. Demand changes trigger
    /// an immediate decision. All agents see the same *previous* assignments.
    pub fn step(&mut self, needs: [bool; N]) -> bool {
        let s = &mut self.state;
        let plan = &self.plan;
        s.tick += 1;
        let elapsed = (s.tick - s.last_decision) as u8;
        if s.tick > 1 && elapsed < plan.interval && s.needs == needs {
            return false;
        }
        s.last_decision = s.tick;
        s.needs.copy_from_slice(&needs);
        s.decisions += s.workers.len() as u64;
        self.follow.fill(Self::IDLE);
        for (&[a, b], bond) in plan.pairs.iter().zip(&mut s.bonds) {
            let (left, right) = (s.workers[a][0], s.workers[b][0]);
            if left != Self::IDLE && left == right {
                *bond = bond.saturating_add(elapsed).min(plan.trust_limit);
                s.cooperations += u64::from(elapsed);
            } else {
                *bond = bond.saturating_sub(elapsed);
            }
            if *bond >= plan.follow_at {
                self.follow[a] = right;
                self.follow[b] = left;
            }
        }
        for (i, [job, energy]) in s.workers.iter_mut().enumerate() {
            let profile = &plan.workers[i];
            *energy = if *job == Self::IDLE {
                energy
                    .saturating_add(plan.recovery.saturating_mul(elapsed))
                    .min(profile.stamina)
            } else {
                energy.saturating_sub(elapsed)
            };
            let preferred = self.follow[i];
            let next = if *energy < plan.interval || (*job == Self::IDLE && *energy < plan.rested) {
                Self::IDLE
            } else if preferred != Self::IDLE
                && needs[preferred as usize]
                && profile.preference.contains(&preferred)
            {
                preferred
            } else {
                profile
                    .preference
                    .iter()
                    .copied()
                    .find(|&task| needs[task as usize])
                    .unwrap_or(Self::IDLE)
            };
            s.changes += u64::from(next != *job);
            *job = next;
        }
        self.summarize();
        true
    }

    fn summarize(&mut self) {
        self.totals.fill(0);
        self.waiting = 0;
        self.idle = 0;
        self.trust = self.state.bonds.iter().map(|&v| u32::from(v)).sum();
        for &[job, energy] in &self.state.workers {
            if job == Self::IDLE {
                self.idle += 1;
                self.waiting += u32::from(energy >= self.plan.rested);
            } else {
                self.totals[job as usize] += 1;
            }
        }
    }

    pub fn snapshot(&self) -> String {
        serde_json::to_string(&self.state).expect("integer workforce state")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn schedule() -> Schedule {
        Schedule {
            workers: vec![
                Worker {
                    preference: vec![3, 1],
                    stamina: 29,
                },
                Worker {
                    preference: vec![0],
                    stamina: 21,
                },
                Worker {
                    preference: vec![1, 3],
                    stamina: 22,
                },
            ],
            pairs: vec![[2, 0]],
            interval: 4,
            rested: 15,
            recovery: 2,
            trust_limit: 10,
            follow_at: 4,
        }
    }

    #[test]
    fn custom_priorities_nonadjacent_partners_and_mid_shift_replay() {
        let mut shifts = Workforce::<4>::new(schedule()).unwrap();
        shifts.step([true, true, false, false]);
        assert_eq!(shifts.staffing(), [1, 2, 0, 0]);
        for _ in 0..3 {
            assert!(!shifts.step([true, true, false, false]));
        }
        let mut restored = Workforce::<4>::new(schedule()).unwrap();
        restored.restore(&shifts.snapshot()).unwrap();
        for i in 0..50 {
            let open = [true; 4];
            shifts.step(open);
            restored.step(open);
            assert_eq!(shifts.snapshot(), restored.snapshot());
            if i == 0 {
                assert_eq!(
                    shifts.assignments().collect::<Vec<_>>(),
                    [Some(1), Some(0), Some(1)]
                );
            }
        }
        let mut independent = schedule();
        independent.pairs.clear();
        let mut free = Workforce::<4>::new(independent).unwrap();
        assert!(free.restore(&shifts.snapshot()).is_err());
        assert_eq!(free.tick(), 0);
        free.step([true; 4]);
        assert_eq!(free.staffing(), [1, 1, 0, 1]);
        free.step([false; 4]);
        assert_eq!(free.idle(), 3);
    }

    #[test]
    fn rejects_repeated_jobs_unknown_tasks_and_overlapping_pairs() {
        for invalid in [vec![0, 0], vec![4], vec![]] {
            let mut plan = schedule();
            plan.workers[0].preference = invalid;
            assert!(Workforce::<4>::new(plan).is_err());
        }
        let mut plan = schedule();
        plan.pairs = vec![[1, 1]];
        assert!(Workforce::<4>::new(plan).is_err());
    }
}
