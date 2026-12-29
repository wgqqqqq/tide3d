//! Compatibility entry for the mirrored double-loop preset. Integer motion
//! is independent of the preset, its delivery accounting and matrix output.
mod double_loop;
pub mod motion;

pub use double_loop::Layout;
use motion::{MAX_COUNT, Motion};

pub const HEADER: usize = 12;

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Stats {
    pub tick: u64,
    pub deliveries: u64,
    pub detours: u64,
    pub delivered: u32,
    pub moving: u32,
    pub yielding: u32,
    pub checksum: u32,
}

#[derive(Debug)]
pub struct Traffic {
    layout: Layout,
    motion: Motion,
    stats: Stats,
}

fn checksum(entries: &[u32]) -> u32 {
    entries
        .iter()
        .fold(0u32, |h, p| h.wrapping_mul(31).wrapping_add(*p))
}

impl Traffic {
    pub fn new(count: usize, layout: Layout) -> Result<Self, &'static str> {
        if count > MAX_COUNT
            || !layout.origin.iter().all(|n| n.abs() <= 1e7)
            || !(0.001..=1000.).contains(&layout.scale)
            || !(1..=1024).contains(&layout.pairs_per_row)
        {
            return Err("Invalid traffic count or layout");
        }
        let motion = Motion::new(count, double_loop::PATH)?;
        let stats = Stats {
            checksum: checksum(motion.packed()),
            ..Stats::default()
        };
        Ok(Self {
            layout,
            motion,
            stats,
        })
    }

    pub fn stats(&self) -> Stats {
        self.stats
    }
    pub fn count(&self) -> usize {
        self.motion.positions().len()
    }

    pub fn step(&mut self, closed: bool) -> Stats {
        let events = self.motion.step(closed);
        self.stats = Stats {
            tick: self.stats.tick + 1,
            deliveries: self.stats.deliveries + u64::from(events.crossings),
            detours: self.stats.detours + u64::from(events.detours),
            delivered: events.crossings,
            moving: events.moving,
            yielding: events.yielding,
            checksum: events.checksum,
        };
        self.stats
    }

    pub fn header(&self) -> [u32; HEADER] {
        let s = self.stats;
        [
            1,
            self.count() as u32,
            s.tick as u32,
            (s.tick >> 32) as u32,
            s.deliveries as u32,
            (s.deliveries >> 32) as u32,
            s.detours as u32,
            (s.detours >> 32) as u32,
            s.delivered,
            s.moving,
            s.yielding,
            s.checksum,
        ]
    }

    /// One integer per agent, no transient GPU output or derived lane positions.
    pub fn snapshot(&self) -> Vec<u32> {
        let mut row = Vec::with_capacity(HEADER + self.count());
        row.extend(self.header());
        row.extend_from_slice(self.motion.packed());
        row
    }

    pub fn restore(&mut self, row: &[u32]) -> Result<(), &'static str> {
        let bad = "Invalid traffic snapshot";
        let count = self.count() as u32;
        if row.len() != HEADER + self.count()
            || row[0] != 1
            || row[1] != count
            || [row[3], row[5], row[7]].iter().any(|&n| n >= 1 << 21)
            || row[8..11].iter().any(|&n| n > count)
        {
            return Err(bad);
        }
        let state = &row[HEADER..];
        if checksum(state) != row[11] || !self.motion.restore(state) {
            return Err(bad);
        }
        let wide = |i: usize| u64::from(row[i]) | (u64::from(row[i + 1]) << 32);
        self.stats = Stats {
            tick: wide(2),
            deliveries: wide(4),
            detours: wide(6),
            delivered: row[8],
            moving: row[9],
            yielding: row[10],
            checksum: row[11],
        };
        Ok(())
    }

    /// Write a contiguous three.js compatible matrix stream. The caller can
    /// omit it entirely for offscreen simulation or reuse storage across frames.
    pub fn matrices(&self, out: &mut [f32]) -> Result<(), &'static str> {
        if out.len() != self.count() * 16 {
            return Err("Wrong traffic matrix capacity");
        }
        double_loop::project(self.layout, &self.motion, out);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn headway_wrap_and_queues_run_without_rendering() {
        let mut direct = Traffic::new(48, Layout::default()).unwrap();
        let mut closed = Traffic::new(48, Layout::default()).unwrap();
        for _ in 0..2_400 {
            let clear = direct.step(false);
            let queued = closed.step(true);
            assert_eq!(clear.moving, 48);
            assert_eq!(queued.moving, 48);
            assert_eq!(clear.detours, 0);
            let path = double_loop::PATH;
            let progress: Vec<_> = closed.motion.positions().map(|(p, _)| p).collect();
            for lane in progress.chunks(path.capacity) {
                let mut sum = 0;
                for (i, &p) in lane.iter().enumerate() {
                    let next = lane[(i + 1) % lane.len()];
                    let d = (next + path.length - p) % path.length;
                    assert!(d >= path.spacing);
                    sum += d;
                }
                assert_eq!(sum, path.length);
            }
        }
        assert!(closed.stats().yielding > 0 && closed.stats().detours > 48);
        assert!(direct.stats().deliveries > closed.stats().deliveries);
        assert!(closed.stats().deliveries >= 48);
    }

    #[test]
    fn reopening_does_not_teleport_agents_already_diverted() {
        let mut active = Traffic::new(1, Layout::default()).unwrap();
        let mut other = Traffic::new(1, Layout::default()).unwrap();
        for _ in 0..50 {
            active.step(true);
            other.step(true);
        }
        assert_eq!(active.stats().detours, 1);
        assert!(active.motion.positions().next().unwrap().1);
        for _ in 0..300 {
            assert_eq!(active.step(false), other.step(true));
        }
        assert!(!active.motion.positions().next().unwrap().1);
    }

    #[test]
    fn resume_delivery_and_reject_invalid_snapshot_without_mutation() {
        let mut original = Traffic::new(49, Layout::default()).unwrap();
        for _ in 0..180 {
            original.step(true);
        }
        let save = original.snapshot();
        let mut resumed = Traffic::new(49, Layout::default()).unwrap();
        resumed.restore(&save).unwrap();
        let mut bad = save.clone();
        bad[HEADER] = bad[HEADER + 1];
        bad[11] = checksum(&bad[HEADER..]);
        assert!(resumed.restore(&bad).is_err());
        assert!(resumed.restore(&save[1..]).is_err());
        assert_eq!(resumed.snapshot(), save);
        for _ in 0..1200 {
            assert_eq!(resumed.step(false), original.step(false));
        }
        assert_eq!(resumed.snapshot(), original.snapshot());
    }

    #[test]
    fn legacy_v1_snapshot_keeps_branch_bits_and_rejects_out_of_range_entries() {
        // Captured from the original two-agent preset after 50 closed steps.
        let v1 = [1, 2, 50, 0, 0, 0, 1, 0, 0, 2, 0, 33096576, 1065091, 78755];
        let mut world = Traffic::new(2, Layout::default()).unwrap();
        for _ in 0..50 {
            world.step(true);
        }
        assert_eq!(world.snapshot(), v1);
        let mut resumed = Traffic::new(2, Layout::default()).unwrap();
        resumed.restore(&v1).unwrap();
        for invalid in [
            u32::MAX,
            double_loop::PATH.length,
            v1[HEADER + 1] | (1 << 20),
        ] {
            let mut bad = v1;
            bad[HEADER + 1] = invalid;
            bad[11] = checksum(&bad[HEADER..]);
            assert!(resumed.restore(&bad).is_err());
            assert_eq!(resumed.snapshot(), v1);
        }
        assert_eq!(world.step(false), resumed.step(false));
    }

    #[test]
    fn bounds_and_transformed_matrix_output() {
        let mut empty = Traffic::new(0, Layout::default()).unwrap();
        empty.step(true);
        assert_eq!(empty.stats().moving, 0);
        assert!(empty.matrices(&mut []).is_ok());
        assert!(Traffic::new(MAX_COUNT + 1, Layout::default()).is_err());
        let layout = Layout {
            origin: [10., 2., 1.],
            scale: 2.,
            ..Layout::default()
        };
        let world = Traffic::new(1, layout).unwrap();
        assert!(world.matrices(&mut [0.; 15]).is_err());
        let mut matrix = [0.; 16];
        world.matrices(&mut matrix).unwrap();
        assert_eq!(&matrix[12..], &[15.7, 2., -55.9, 1.]);
        assert_eq!(matrix[10], 2.);
    }
}
