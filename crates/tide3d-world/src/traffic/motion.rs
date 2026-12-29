//! Integer progress on repeated, ordered circuits. All distances use the
//! caller's unit. A branch shares headway with the main path through its merge.

// Retain the v1 one-word representation, including its branch flag.
pub const MAX_COUNT: usize = 65_536;
const DIVERTED: u32 = 1 << 20;

/// Each group of up to `capacity` agents starts evenly spaced on its own loop.
/// The first phase advances by `phase_stride` between groups. A speed policy
/// returns the desired displacement per step for (agent index, on branch).
#[derive(Clone, Copy, Debug)]
pub struct Circuit {
    /// Path length in 2..=2^20. Markers are in [0, length).
    pub length: u32,
    pub capacity: usize,
    pub spacing: u32,
    pub fork: u32,
    pub merge: u32,
    pub checkpoint: u32,
    pub phase: u32,
    pub phase_stride: u32,
    pub speed: fn(u32, bool) -> u32,
}

impl Circuit {
    fn distance(&self, p: u32, next: u32) -> u32 {
        if next > p {
            next - p
        } else {
            self.length - p + next
        }
    }
}

/// Events for one step. The caller decides what a checkpoint crossing means.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Step {
    pub crossings: u32,
    pub detours: u32,
    pub moving: u32,
    pub yielding: u32,
    pub checksum: u32,
}

#[derive(Debug)]
pub struct Motion {
    path: Circuit,
    state: Vec<u32>,
}

impl Motion {
    pub fn new(count: usize, path: Circuit) -> Result<Self, &'static str> {
        if count > MAX_COUNT
            || !(2..=DIVERTED).contains(&path.length)
            || path.spacing == 0
            || path.capacity == 0
            || path.capacity > (path.length / path.spacing) as usize
            || path.fork >= path.merge
            || path.merge >= path.length
            || path.checkpoint >= path.length
        {
            return Err("Invalid circuit or agent count");
        }
        let mut state = vec![0; count];
        let length = u64::from(path.length);
        for (lane, group) in state.chunks_mut(path.capacity).enumerate() {
            let phase = u64::from(path.phase) + lane as u64 * u64::from(path.phase_stride);
            let n = group.len() as u64;
            for (i, p) in group.iter_mut().enumerate() {
                *p = ((phase + i as u64 * length / n) % length) as u32;
            }
        }
        Ok(Self { path, state })
    }

    /// Progress and branch selection in stable agent order.
    pub fn positions(&self) -> impl ExactSizeIterator<Item = (u32, bool)> + '_ {
        self.state
            .iter()
            .map(|&v| (v & !DIVERTED, v & DIVERTED != 0))
    }

    /// Read each leader's pre-step position, including across the wrap.
    /// Closing the main path diverts only new entrants at the fork.
    pub fn step(&mut self, closed: bool) -> Step {
        let mut s = Step::default();
        let path = self.path;
        for (lane, group) in self.state.chunks_mut(path.capacity).enumerate() {
            let first = group[0];
            for i in 0..group.len() {
                let old = group[i];
                let p = old & !DIVERTED;
                let leader = group.get(i + 1).copied().unwrap_or(first) & !DIVERTED;
                let diverted = old & DIVERTED != 0;
                let id = (lane * path.capacity + i) as u32;
                let wanted = (path.speed)(id, diverted);
                let speed = wanted.min(path.distance(p, leader) - path.spacing);
                s.moving += u32::from(speed != 0);
                s.yielding += u32::from(speed < wanted);
                // Headway limits a step to less than one loop. A marker
                // just after zero may still be crossed on a wrapping step.
                let entering = closed && speed >= path.distance(p, path.fork);
                s.detours += u32::from(entering);
                s.crossings += u32::from(speed >= path.distance(p, path.checkpoint));
                let end = p + speed;
                let q = if end >= path.length {
                    end - path.length
                } else {
                    end
                };
                let on_branch = (diverted && end < path.merge)
                    || (entering && (path.fork..path.merge).contains(&q));
                group[i] = if on_branch { q | DIVERTED } else { q };
                s.checksum = s.checksum.wrapping_mul(31).wrapping_add(group[i]);
            }
        }
        s
    }

    pub(super) fn packed(&self) -> &[u32] {
        &self.state
    }

    // Validate all positions before subtracting or mutating. A well-ordered
    // group winds exactly once, even when the first agent is not at zero.
    pub(super) fn restore(&mut self, state: &[u32]) -> bool {
        let path = self.path;
        if self.state.len() != state.len()
            || state.iter().any(|&v| {
                let p = v & !DIVERTED;
                p >= path.length || (v != p && !(path.fork..path.merge).contains(&p))
            })
        {
            return false;
        }
        for group in state.chunks(path.capacity) {
            let mut length = 0u64;
            for (i, &v) in group.iter().enumerate() {
                let next = group[(i + 1) % group.len()];
                let d = path.distance(v & !DIVERTED, next & !DIVERTED);
                if d < path.spacing {
                    return false;
                }
                length += u64::from(d);
            }
            if length != u64::from(path.length) {
                return false;
            }
        }
        self.state.copy_from_slice(state);
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const BELT: Circuit = Circuit {
        length: 40,
        capacity: 3,
        spacing: 4,
        fork: 2,
        merge: 11,
        checkpoint: 0,
        phase: 37,
        phase_stride: 9,
        speed: |_, branch| if branch { 3 } else { 8 },
    };

    #[test]
    fn conveyor_counts_a_wrap_and_selects_a_branch_in_one_step() {
        let mut belt = Motion::new(4, BELT).unwrap();
        let positions = |m: &Motion| m.positions().collect::<Vec<_>>();
        assert_eq!(
            positions(&belt),
            [(37, false), (10, false), (23, false), (6, false)]
        );
        let first = belt.step(true);
        assert_eq!((first.crossings, first.detours), (1, 1));
        assert_eq!(
            positions(&belt),
            [(5, true), (18, false), (31, false), (14, false)]
        );
        assert_eq!(belt.step(false).crossings, 0);
        assert_eq!(belt.positions().next(), Some((8, true)));
        let merged = belt.step(false);
        assert_eq!(
            (merged.crossings, merged.detours, merged.yielding),
            (1, 0, 1)
        );
        assert_eq!(
            positions(&belt),
            [(11, false), (34, false), (4, false), (30, false)]
        );
    }

    #[test]
    fn invalid_layouts_are_rejected_before_initialization() {
        for path in [
            Circuit {
                length: DIVERTED + 1,
                ..BELT
            },
            Circuit { spacing: 0, ..BELT },
            Circuit {
                capacity: 0,
                ..BELT
            },
            Circuit {
                capacity: 11,
                ..BELT
            },
            Circuit {
                fork: BELT.merge,
                ..BELT
            },
            Circuit {
                merge: BELT.length,
                ..BELT
            },
            Circuit {
                checkpoint: BELT.length,
                ..BELT
            },
        ] {
            assert!(Motion::new(1, path).is_err());
        }
    }
}
