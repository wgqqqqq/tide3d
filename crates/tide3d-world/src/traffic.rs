//! Fixed-step, no-passing traffic on repeated racetracks. Progress is integer
//! millimetres on a reference circuit. The bypass shares the main lane's
//! headway, so no special cases are needed when the two branches merge.
//! Simulation and save state are independent of scene residency.
const CAPACITY: usize = 24;
const MAX_COUNT: usize = 65_536;
const STRAIGHT: u32 = 56_100;
const TURN: u32 = 4_555;
const LAP: u32 = 2 * (STRAIGHT + TURN);
const FORK: u32 = 15_000;
const MERGE: u32 = 33_000;
const GAP: u32 = 3_800;
const DIVERTED: u32 = 1 << 20;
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

/// A mirrored pair fits up to 48 agents. Additional pairs form a rectangular
/// grid beyond the first row. Local -Z is forward. Units are metres.
#[derive(Clone, Copy, Debug)]
pub struct Layout {
    pub origin: [f64; 3],
    pub scale: f64,
    pub pairs_per_row: u32,
}

impl Default for Layout {
    fn default() -> Self {
        Self {
            origin: [0.; 3],
            scale: 1.,
            pairs_per_row: 16,
        }
    }
}

#[derive(Debug)]
pub struct Traffic {
    layout: Layout,
    state: Vec<u32>,
    stats: Stats,
}

fn checksum(entries: &[u32]) -> u32 {
    entries
        .iter()
        .fold(0u32, |h, p| h.wrapping_mul(31).wrapping_add(*p))
}

fn gap(p: u32, next: u32) -> u32 {
    if next > p { next - p } else { LAP - p + next }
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
        let mut state = vec![0; count];
        // Fill a pair evenly; IDs on each circuit are in cyclic travel order.
        for (lane, cars) in state.chunks_mut(CAPACITY).enumerate() {
            let len = cars.len() as u32;
            let phase = (lane as u32 * 1877 + 12000) % LAP;
            for (i, p) in cars.iter_mut().enumerate() {
                *p = (phase + i as u32 * LAP / len) % LAP;
            }
        }
        let stats = Stats {
            checksum: checksum(&state),
            ..Stats::default()
        };
        Ok(Self {
            layout,
            state,
            stats,
        })
    }

    pub fn stats(&self) -> Stats {
        self.stats
    }
    pub fn count(&self) -> usize {
        self.state.len()
    }

    /// Each agent checks its leader's pre-step position, including across the
    /// wrap. Closing an edge only diverts new entrants. Existing traffic clears.
    pub fn step(&mut self, closed: bool) -> Stats {
        let mut s = Stats {
            tick: self.stats.tick + 1,
            deliveries: self.stats.deliveries,
            detours: self.stats.detours,
            ..Stats::default()
        };
        for (lane, cars) in self.state.chunks_mut(CAPACITY).enumerate() {
            let first = cars[0];
            for i in 0..cars.len() {
                let old = cars[i];
                let p = old & !DIVERTED;
                let leader = cars.get(i + 1).copied().unwrap_or(first) & !DIVERTED;
                let mut diverted = old & DIVERTED != 0;
                let id = (lane * CAPACITY + i) as u32;
                let cruise = 100 + (id * 17 + 5) % 46;
                // Reserve extra traversal time along the longer, narrower bypass.
                let wanted = if diverted { cruise * 2 / 3 } else { cruise };
                let speed = wanted.min(gap(p, leader) - GAP);
                s.moving += u32::from(speed != 0);
                s.yielding += u32::from(speed < wanted);
                let mut q = p + speed;
                if closed && p < FORK && q >= FORK {
                    diverted = true;
                    s.detours += 1;
                }
                if q >= MERGE {
                    diverted = false;
                }
                if p < STRAIGHT && q >= STRAIGHT {
                    s.delivered += 1;
                }
                if q >= LAP {
                    q -= LAP;
                }
                cars[i] = if diverted { q | DIVERTED } else { q };
                s.checksum = s.checksum.wrapping_mul(31).wrapping_add(cars[i]);
            }
        }
        s.deliveries += u64::from(s.delivered);
        self.stats = s;
        s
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
        row.extend_from_slice(&self.state);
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
        if checksum(state) != row[11] {
            return Err(bad);
        }
        for lane in state.chunks(CAPACITY) {
            let mut length = 0;
            for (i, &v) in lane.iter().enumerate() {
                let p = v & !DIVERTED;
                if p >= LAP || (p != v && !(FORK..MERGE).contains(&p)) {
                    return Err(bad);
                }
                let d = gap(p, lane[(i + 1) % lane.len()] & !DIVERTED);
                if !(GAP..=LAP).contains(&d) {
                    return Err(bad);
                }
                length += d;
            }
            if length != LAP {
                return Err(bad);
            }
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
        self.state.copy_from_slice(state);
        Ok(())
    }

    /// Write a contiguous three.js compatible matrix stream. The caller can
    /// omit it entirely for offscreen simulation or reuse storage across frames.
    pub fn matrices(&self, out: &mut [f32]) -> Result<(), &'static str> {
        if out.len() != self.count() * 16 {
            return Err("Wrong traffic matrix capacity");
        }
        let Layout {
            origin: [x, y, z],
            scale,
            pairs_per_row,
        } = self.layout;
        for (lane, cars) in self.state.chunks(CAPACITY).enumerate() {
            let sign = if lane % 2 == 0 { 1. } else { -1. };
            let pair = lane / 2;
            let (col, depth) = if pair == 0 {
                (0, 0.)
            } else {
                let n = pairs_per_row as usize;
                ((pair - 1) % n, 90. + ((pair - 1) / n) as f64 * 70.)
            };
            for (i, &bits) in cars.iter().enumerate() {
                let (offset, t, dx, dz) = pose(bits);
                let column = 4.3 + col as f64 * 8.6;
                let px = x + scale * sign * (column + offset);
                let pz = z - scale * (depth + t);
                let a = (dz * scale) as f32;
                let b = (dx * sign * scale) as f32;
                let j = (lane * CAPACITY + i) * 16;
                out[j..j + 16].copy_from_slice(&[
                    a,
                    0.,
                    b,
                    0.,
                    0.,
                    scale as f32,
                    0.,
                    0.,
                    -b,
                    0.,
                    a,
                    0.,
                    px as f32,
                    y as f32,
                    pz as f32,
                    1.,
                ]);
            }
        }
        Ok(())
    }
}

fn pose(bits: u32) -> (f64, f64, f64, f64) {
    let p = bits & !DIVERTED;
    let (p, sign) = if p >= LAP / 2 {
        (p - LAP / 2, -1.)
    } else {
        (p, 1.)
    };
    let (mut x, mut t, mut dx, mut dz) = (-1.45, 16.45 + f64::from(p) * 0.001, 0., 1.);
    if p >= STRAIGHT {
        let (s, c) = (f64::from(p - STRAIGHT) * std::f64::consts::PI / f64::from(TURN)).sin_cos();
        (x, t, dx, dz) = (-1.45 * c, 72.55 + 1.45 * s, s, c);
    } else if bits & DIVERTED != 0 {
        let d = (p - FORK).min(MERGE - p);
        let u = (f64::from(d) / 5000.).min(1.);
        x += 1.2 * u * u * (3. - 2. * u);
        let k = if p - FORK < MERGE - p { 1.44 } else { -1.44 };
        let slope = k * u * (1. - u);
        dz = 1. / (1. + slope * slope).sqrt();
        dx = slope * dz;
    }
    if sign < 0. {
        (-x, 89. - t, -dx, -dz)
    } else {
        (x, t, dx, dz)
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
            for lane in closed.state.chunks(CAPACITY) {
                let mut sum = 0;
                for (i, p) in lane.iter().enumerate() {
                    let d = gap(p & !DIVERTED, lane[(i + 1) % lane.len()] & !DIVERTED);
                    assert!(d >= GAP);
                    sum += d;
                }
                assert_eq!(sum, LAP);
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
        assert!(active.state[0] & DIVERTED != 0);
        for _ in 0..300 {
            assert_eq!(active.step(false), other.step(true));
        }
        assert_eq!(active.state[0] & DIVERTED, 0);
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
