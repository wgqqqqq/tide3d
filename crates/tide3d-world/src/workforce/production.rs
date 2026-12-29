//! Production staffing preset shared by Settlement and Logistics. Keeps
//! staffing slots and aggregate reporting specific to this supply chain.
use super::{MAX_COUNT, Schedule, Worker, Workforce};

fn profile(id: u32, seed: u32, count: u32) -> Worker {
    let mut bits = (id ^ seed)
        .wrapping_mul(747_796_405)
        .wrapping_add(2_891_336_453);
    bits ^= bits >> 16;
    let trade = ([0, 1, 2, 2, 0, 1][(id % 6) as usize] + (seed % 3) as u8) % 3;
    let second = (trade + 1 + (bits & 1) as u8) % 3;
    Worker {
        preference: if count >= 6 && id % 6 < 3 {
            vec![trade]
        } else {
            vec![trade, second, 3 - trade - second]
        },
        stamina: 120 + ((bits >> 8) % 136) as u8,
    }
}

pub struct ProductionCrew {
    roster: Workforce<3>,
    seed: u32,
    checksum: u32,
}

impl ProductionCrew {
    pub fn new(count: u32, seed: u32, saved: &str) -> Result<Self, String> {
        if !(1..=MAX_COUNT).contains(&(count as usize)) {
            return Err("Invalid production crew population".into());
        }
        let mut roster = Workforce::new(Schedule {
            workers: (0..count).map(|id| profile(id, seed, count)).collect(),
            pairs: (0..count as usize / 2)
                .map(|i| [2 * i, 2 * i + 1])
                .collect(),
            interval: 30,
            rested: 120,
            recovery: 3,
            trust_limit: 180,
            follow_at: 30,
        })?;
        if !saved.is_empty() {
            roster.restore(saved)?;
        }
        let mut crew = Self {
            roster,
            seed,
            checksum: 0,
        };
        crew.update_checksum();
        Ok(crew)
    }

    pub fn tick(&self) -> u64 {
        self.roster.tick()
    }

    /// Source, transport, consumer.
    pub fn staffing(&self) -> [u32; 3] {
        self.roster.staffing()
    }
    pub fn observe(&self) -> [f64; 12] {
        let s = &self.roster.state;
        let [gatherers, carriers, makers] = self.staffing();
        [
            s.tick as f64,
            s.workers.len() as f64,
            gatherers.into(),
            carriers.into(),
            makers.into(),
            self.roster.idle().into(),
            s.changes as f64,
            s.cooperations as f64,
            self.roster.trust.into(),
            s.decisions as f64,
            self.checksum.into(),
            self.roster.waiting.into(),
        ]
    }

    pub fn step(&mut self, needs: [bool; 3]) -> [f64; 12] {
        if self.roster.step(needs) {
            self.update_checksum();
        }
        self.observe()
    }

    fn update_checksum(&mut self) {
        let state = &self.roster.state;
        let mut value = self.seed;
        for &row in &state.workers {
            value = value
                .wrapping_mul(31)
                .wrapping_add(u16::from_le_bytes(row).into());
        }
        for &bond in &state.bonds {
            value = value.wrapping_mul(31).wrapping_add(bond.into());
        }
        self.checksum = value;
    }

    pub fn snapshot(&self) -> String {
        self.roster.snapshot()
    }
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn all_population_tiers_react_to_vacancies_and_need_rest() {
        for count in [100, 1000, 10000] {
            let mut world = ProductionCrew::new(count, 42, "").unwrap();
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
        let mut experienced = ProductionCrew::new(6, 0, "").unwrap();
        let mut new_hires = ProductionCrew::new(6, 0, "").unwrap();
        for _ in 0..30 {
            experienced.step([false, false, true]);
        }
        new_hires.step([false, false, true]);
        let old_group = experienced.step([true; 3]);
        let new_group = new_hires.step([true; 3]);
        assert_eq!(experienced.roster.state.bonds[2], 30);
        assert_eq!(new_hires.roster.state.bonds[2], 1);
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
            let mut a = ProductionCrew::new(count, u32::MAX, "").unwrap();
            for _ in 0..239 {
                a.step([true, true, false]);
            }
            let mut b = ProductionCrew::new(count, u32::MAX, &a.snapshot()).unwrap();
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
        assert!(ProductionCrew::new(0, 4, "").is_err());
        assert!(ProductionCrew::new(MAX_COUNT as u32 + 1, 4, "").is_err());
        let mut w = ProductionCrew::new(7, 4, "").unwrap();
        w.step([false; 3]);
        assert!(ProductionCrew::new(7, 5, &w.snapshot()).is_err());
        assert!(ProductionCrew::new(6, 4, &w.snapshot()).is_err());
        for job in [1, 42] {
            w.roster.state.workers[3][0] = job;
            assert!(ProductionCrew::new(7, 4, &w.snapshot()).is_err());
        }
        w.roster.state.workers[3][0] = Workforce::<3>::IDLE;
        w.roster.state.bonds[0] = u8::MAX;
        assert!(ProductionCrew::new(7, 4, &w.snapshot()).is_err());
    }
}
