//! Deterministic work shifts independent of scene residency. A worker has a
//! preferred trade and a regular partner. Specialists wait for their trade.
//! Generalists can fill vacancies and will keep working with a trusted peer.
use serde::{Deserialize, Serialize};

const IDLE: u8 = 3;
const SHIFT: u8 = 30;
const RESTED: u8 = 120;
const MAX_TRUST: u8 = 180;
const MAX_COUNT: u32 = 65_536;

/// Immutable traits are regenerated from stable worker IDs, including load.
struct Profile {
    trade: u8,
    specialist: bool,
    second: u8,
    stamina: u8,
}

impl Profile {
    fn new(id: u32, seed: u32, count: u32) -> Self {
        // Balance every six hires, including a same-trade pair and a pair of
        // generalists whose trades differ. Keep small teams cross-trained.
        let mut bits = (id ^ seed)
            .wrapping_mul(747_796_405)
            .wrapping_add(2_891_336_453);
        bits ^= bits >> 16;
        let trade = ([0, 1, 2, 2, 0, 1][(id % 6) as usize] + (seed % 3) as u8) % 3;
        Self {
            trade,
            specialist: count >= 6 && id % 6 < 3,
            second: (trade + 1 + (bits & 1) as u8) % 3,
            stamina: RESTED + ((bits >> 8) % 136) as u8,
        }
    }

    fn choose(&self, old: u8, energy: u8, peer: u8, trust: u8, needs: [bool; 3]) -> u8 {
        if energy < SHIFT || (old == IDLE && energy < RESTED) {
            return IDLE;
        }
        let open = |job: u8| job != IDLE && needs[job as usize];
        if self.specialist {
            return if open(self.trade) { self.trade } else { IDLE };
        }
        if trust >= SHIFT && open(peer) {
            return peer;
        }
        [self.trade, self.second, 3 - self.trade - self.second]
            .into_iter()
            .find(|&job| open(job))
            .unwrap_or(IDLE)
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct State {
    version: u8,
    seed: u32,
    tick: u64,
    last_decision: u64,
    needs: [bool; 3],
    changes: u64,
    cooperations: u64,
    decisions: u64,
    workers: Vec<[u8; 2]>, // [assignment, remaining stamina] at last_decision
    bonds: Vec<u8>,        // one reciprocal relationship per adjacent pair
}

/// Aggregate observations are cached. No worker objects cross the script
/// boundary on regular updates, including the ticks between staffing changes.
pub struct Workforce {
    profiles: Vec<Profile>,
    state: State,
    totals: [u32; 4],
    trust: u32,
    waiting: u32,
    checksum: u32,
}

impl Workforce {
    pub fn new(count: u32, seed: u32, saved: &str) -> Result<Self, String> {
        if !(1..=MAX_COUNT).contains(&count) {
            return Err("Invalid workforce population".into());
        }
        let profiles: Vec<_> = (0..count).map(|id| Profile::new(id, seed, count)).collect();
        let state = if saved.is_empty() {
            State {
                version: 1,
                seed,
                tick: 0,
                last_decision: 0,
                needs: [false; 3],
                changes: 0,
                cooperations: 0,
                decisions: 0,
                workers: profiles.iter().map(|p| [IDLE, p.stamina]).collect(),
                bonds: vec![0; count as usize / 2],
            }
        } else {
            let bad = "Invalid workforce checkpoint";
            let state: State = serde_json::from_str(saved).map_err(|_| bad)?;
            if state.version != 1
                || state.seed != seed
                || state.workers.len() != profiles.len()
                || state.bonds.len() != profiles.len() / 2
                || state.bonds.iter().any(|&trust| trust > MAX_TRUST)
                || state.tick < state.last_decision
                || state.tick - state.last_decision >= u64::from(SHIFT)
                || (state.tick != 0 && state.last_decision == 0)
                || [state.tick, state.decisions, state.cooperations]
                    .iter()
                    .any(|&v| v >= 1 << 53)
                || state.changes > state.decisions
                || state.decisions > state.tick.saturating_mul(count.into())
                || !state.decisions.is_multiple_of(count.into())
                || state.cooperations > state.tick.saturating_mul((count / 2).into())
                || state
                    .workers
                    .iter()
                    .zip(&profiles)
                    .any(|(&[job, energy], profile)| {
                        energy > profile.stamina
                            || job > IDLE
                            || (job != IDLE
                                && (!state.needs[job as usize]
                                    || energy < SHIFT
                                    || profile.specialist && job != profile.trade))
                    })
            {
                return Err(bad.into());
            }
            state
        };
        let mut world = Self {
            profiles,
            state,
            totals: [0; 4],
            trust: 0,
            waiting: 0,
            checksum: 0,
        };
        world.summarize();
        Ok(world)
    }

    pub fn tick(&self) -> u64 {
        self.state.tick
    }

    /// Active crew in source, carrier and consumer order.
    pub fn staffing(&self) -> [u32; 3] {
        let [source, transport, consumer, _] = self.totals;
        [source, transport, consumer]
    }

    /// Tick, population, gatherers, carriers, makers, idle, cumulative changes
    /// (including idle transitions), partner-ticks of shared work, total trust,
    /// individual decisions, worker state checksum and rested subset of idle.
    pub fn observe(&self) -> [f64; 12] {
        let s = &self.state;
        [
            s.tick as f64,
            s.workers.len() as f64,
            self.totals[0].into(),
            self.totals[1].into(),
            self.totals[2].into(),
            self.totals[3].into(),
            s.changes as f64,
            s.cooperations as f64,
            self.trust.into(),
            s.decisions as f64,
            self.checksum.into(),
            self.waiting.into(),
        ]
    }

    /// Advance one 60 Hz tick. Reconsider jobs immediately on any demand
    /// change and at least twice per second. Charge the actual elapsed work,
    /// so a burst of vacancies cannot grant extra rest or instant friendship.
    pub fn step(&mut self, needs: [bool; 3]) -> [f64; 12] {
        let s = &mut self.state;
        s.tick += 1;
        let elapsed = (s.tick - s.last_decision) as u8;
        if s.tick > 1 && elapsed < SHIFT && s.needs == needs {
            return self.observe();
        }
        s.last_decision = s.tick;
        s.needs = needs;
        s.decisions += s.workers.len() as u64;
        for (i, pair) in s.workers.chunks_mut(2).enumerate() {
            // Both people see the same pre-decision jobs.
            let old = [pair[0][0], pair.get(1).map_or(IDLE, |p| p[0])];
            let trust = if let Some(bond) = s.bonds.get_mut(i) {
                if old[0] != IDLE && old[0] == old[1] {
                    *bond = bond.saturating_add(elapsed).min(MAX_TRUST);
                    s.cooperations += u64::from(elapsed);
                } else {
                    *bond = bond.saturating_sub(elapsed);
                }
                *bond
            } else {
                0
            };
            for (j, [job, energy]) in pair.iter_mut().enumerate() {
                let profile = &self.profiles[2 * i + j];
                *energy = if *job == IDLE {
                    energy.saturating_add(3 * elapsed).min(profile.stamina)
                } else {
                    energy.saturating_sub(elapsed)
                };
                let next = profile.choose(*job, *energy, old[1 - j], trust, needs);
                s.changes += u64::from(next != *job);
                *job = next;
            }
        }
        self.summarize();
        self.observe()
    }

    fn summarize(&mut self) {
        self.totals = [0; 4];
        self.waiting = 0;
        self.trust = 0;
        let mut checksum = self.state.seed;
        for &[job, energy] in &self.state.workers {
            self.totals[job as usize] += 1;
            self.waiting += u32::from(job == IDLE && energy >= RESTED);
            checksum = checksum
                .wrapping_mul(31)
                .wrapping_add(u16::from_le_bytes([job, energy]).into());
        }
        for &bond in &self.state.bonds {
            self.trust += u32::from(bond);
            checksum = checksum.wrapping_mul(31).wrapping_add(bond.into());
        }
        self.checksum = checksum;
    }

    /// Persist only mutable state. Catch-up to the next decision continues
    /// from the stored decision clock, even for a mid-shift checkpoint.
    pub fn snapshot(&self) -> String {
        serde_json::to_string(&self.state).expect("integer workforce state")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn all_population_tiers_react_to_vacancies_and_need_rest() {
        for count in [100, 1000, 10000] {
            let mut world = Workforce::new(count, 42, "").unwrap();
            let start = world.step([true; 3]);
            assert!(start[2..5].iter().all(|&workers| workers > 0.));
            assert_eq!(start[9], count as f64);
            let closed = world.step([true, false, true]);
            assert_eq!(closed[3], 0.);
            assert!(closed[2] + closed[4] > start[2] + start[4]);
            assert!(closed[11] > 0.);
            let reopened = world.step([false, true, false]);
            assert!(reopened[3] > start[3]);
            assert_eq!(reopened[4], 0.);
            let mut rested = false;
            for _ in 0..540 {
                let r = world.step([true; 3]);
                assert_eq!(r[2..=5].iter().sum::<f64>(), count as f64);
                assert!(r[2..=4].iter().all(|&workers| workers > 0.));
                rested |= r[5] > r[11];
            }
            assert!(rested);
            assert!(world.observe()[7] > 0.);
            assert!(world.observe()[9] < 30. * count as f64);
            assert!(world.snapshot().len() < count as usize * 12 + 300);
        }
    }

    #[test]
    fn working_together_changes_a_later_choice() {
        // IDs 4 and 5 prefer different trades. They initially work on the
        // same open task. Only the experienced pair stays together at reopen.
        let mut experienced = Workforce::new(6, 0, "").unwrap();
        let mut new_hires = Workforce::new(6, 0, "").unwrap();
        for _ in 0..30 {
            experienced.step([false, false, true]);
        }
        new_hires.step([false, false, true]);
        let old_group = experienced.step([true; 3]);
        let new_group = new_hires.step([true; 3]);
        assert_eq!(experienced.state.bonds[2], 30);
        assert_eq!(new_hires.state.bonds[2], 1);
        assert_eq!((old_group[4], new_group[4]), (4., 2.));
        for _ in 0..61 {
            experienced.step([false; 3]);
        }
        assert_eq!(experienced.observe()[8], 0.);
        assert_eq!(experienced.observe()[11], 6.);
        assert_eq!(experienced.step([true; 3])[4], 2.);
    }

    #[test]
    fn mid_shift_resume_is_identical_for_odd_and_even_teams() {
        for count in [1, 2, 3, 5, 101, 1000] {
            let mut a = Workforce::new(count, u32::MAX, "").unwrap();
            for _ in 0..239 {
                a.step([true, true, false]);
            }
            let mut b = Workforce::new(count, u32::MAX, &a.snapshot()).unwrap();
            assert_eq!(a.observe(), b.observe());
            for i in 0..360 {
                let demand = [i > 13, i % 17 > 3, i < 100];
                assert_eq!(a.step(demand), b.step(demand));
            }
            assert_eq!(a.snapshot(), b.snapshot());
        }
    }

    #[test]
    fn rejects_wrong_configuration_and_invalid_worker_state() {
        assert!(Workforce::new(0, 4, "").is_err());
        assert!(Workforce::new(MAX_COUNT + 1, 4, "").is_err());
        let mut w = Workforce::new(7, 4, "").unwrap();
        w.step([false; 3]);
        assert!(Workforce::new(7, 5, &w.snapshot()).is_err());
        assert!(Workforce::new(6, 4, &w.snapshot()).is_err());
        for job in [1, 42] {
            w.state.workers[3][0] = job;
            assert!(Workforce::new(7, 4, &w.snapshot()).is_err());
        }
        w.state.workers[3][0] = IDLE;
        w.state.bonds[0] = u8::MAX;
        assert!(Workforce::new(7, 4, &w.snapshot()).is_err());
    }
}
