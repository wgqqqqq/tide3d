//! Fixed-step motion on a pair of parallel lanes. Distances are measured along
//! the centre line. The host maps (progress, lateral offset) onto its own path.
const HZ: f64 = crate::HZ as f64;
const NONE: usize = usize::MAX;

#[derive(Debug)]
struct Agent {
    s: f64,
    phase: f64,
    lane: usize,
    cruise: f64,
    speed: f64,
    braking: bool,
    remaining: u32,
    ahead: [usize; 2],
    behind: [usize; 2],
    travel: f64,
}

impl Agent {
    fn occupies(&self, lane: usize) -> bool {
        self.lane == lane || self.remaining != 0
    }
}

#[derive(Debug)]
pub struct Flow {
    length: f64,
    offset: f64,
    gap: f64,
    acceleration: f64,
    duration: u32,
    entrance: f64,
    exit: f64,
    blocked: usize,
    agents: Vec<Agent>,
    order: Vec<usize>,
    moves: Vec<usize>,
    tick: u64,
    passes: u64,
    changes: u64,
    waiting: usize,
    violations: u64,
}

fn lane(side: f64) -> Result<usize, &'static str> {
    match side {
        -1. => Ok(0),
        1. => Ok(1),
        _ => Err("Lane side must be -1 or 1"),
    }
}

// Both arguments already lie in one lap.
fn distance(from: f64, to: f64, length: f64) -> f64 {
    let d = to - from;
    if d < 0. { length + d } else { d }
}

impl Flow {
    /// Options: length, lane offset, minimum centre spacing, acceleration,
    /// lane-change seconds, closure start and end, closed side (-1 or 1).
    /// Each agent supplies unwrapped progress, side, cruise and initial speed.
    /// Units are metres and seconds. Input order assigns permanent IDs.
    pub fn new(options: &[f64], agents: &[f64]) -> Result<Self, &'static str> {
        let &[
            length,
            offset,
            gap,
            acceleration,
            seconds,
            entrance,
            exit,
            side,
        ] = options
        else {
            return Err("Expected eight flow options");
        };
        // Same finite-world envelope as the scripting API. Huge finite
        // distances can swallow individual movements or overflow on step.
        if !options.iter().all(|x| x.abs() <= 1e12)
            || length <= 0.
            || offset <= 0.
            || gap <= 0.
            || gap > length
            || acceleration <= 0.
            || seconds <= 0.
            || seconds * HZ > u32::MAX as f64
            || entrance < 0.
            || entrance >= exit
            || exit > length
        {
            return Err("Invalid flow options or closure interval");
        }
        if !agents.len().is_multiple_of(4) || !agents.iter().all(|x| x.abs() <= 1e12) {
            return Err("Expected finite flow agents with four values each");
        }
        let mut flow = Self {
            length,
            offset,
            gap,
            acceleration,
            duration: (seconds * HZ).ceil() as u32,
            entrance,
            exit,
            blocked: lane(side)?,
            agents: Vec::with_capacity(agents.len() / 4),
            order: (0..agents.len() / 4).collect(),
            moves: Vec::new(),
            tick: 0,
            passes: 0,
            changes: 0,
            waiting: 0,
            violations: 0,
        };
        for &[s, side, cruise, speed] in agents.as_chunks::<4>().0 {
            if cruise <= 0. || speed < 0. {
                return Err("Expected positive cruise and non-negative speed");
            }
            flow.agents.push(Agent {
                s,
                phase: s.rem_euclid(length),
                lane: lane(side)?,
                cruise,
                speed,
                braking: false,
                remaining: 0,
                ahead: [NONE; 2],
                behind: [NONE; 2],
                travel: 0.,
            });
        }
        flow.index();
        for a in &flow.agents {
            if flow.ahead(a, a.lane) + gap * 1e-9 < gap {
                return Err("Initial agents overlap on a lane");
            }
        }
        Ok(flow)
    }

    // Two cyclic sweeps index both lanes, including at the seam. A changing
    // agent reserves both lanes for the entire manoeuvre.
    fn index(&mut self) {
        let agents = &mut self.agents;
        self.order
            .sort_unstable_by(|&i, &j| agents[i].phase.total_cmp(&agents[j].phase).then(i.cmp(&j)));
        self.neighbors();
    }

    fn neighbors(&mut self) {
        let agents = &mut self.agents;
        for forward in [true, false] {
            let mut last = [NONE; 2];
            let n = self.order.len();
            for k in (0..n).chain(0..n) {
                let i = self.order[if forward { k } else { n - k - 1 }];
                let a = &mut agents[i];
                let neighbors = last.map(|id| if id == i { NONE } else { id });
                if forward {
                    a.behind = neighbors;
                } else {
                    a.ahead = neighbors;
                }
                last[a.lane] = i;
                if a.remaining != 0 {
                    last[1 - a.lane] = i;
                }
            }
        }
    }

    fn ahead(&self, a: &Agent, lane: usize) -> f64 {
        match a.ahead[lane] {
            NONE => f64::INFINITY,
            id => distance(a.phase, self.agents[id].phase, self.length),
        }
    }

    fn merge(&self, a: &Agent, closed: bool) -> bool {
        if a.remaining != 0 {
            return false;
        }
        let target = 1 - a.lane;
        let horizon = self.duration as f64 / HZ + 2.;
        let inside = a.phase >= self.entrance && a.phase < self.exit;
        let near =
            distance(a.phase, self.entrance, self.length) < a.cruise * horizon + self.gap * 3.;
        if closed && target == self.blocked && (inside || near) {
            return false;
        }
        let forced = closed && !inside && near && a.lane == self.blocked;
        let room = if forced { self.gap } else { self.gap * 1.3 };
        let rear = a.behind[target];
        if self.ahead(a, target) < room
            || (rear != NONE && distance(self.agents[rear].phase, a.phase, self.length) < room)
        {
            return false;
        }
        if forced {
            return true;
        }
        // Compare attainable progress in the two lanes, not merely which
        // neighbour is farther away. Ignore leaders already moving out.
        let lead = a.ahead[a.lane];
        if lead == NONE || self.agents[lead].remaining != 0 {
            return false;
        }
        let leader = &self.agents[lead];
        let current = self.ahead(a, a.lane) - room + leader.cruise * horizon;
        let next = a.ahead[target];
        leader.cruise < a.cruise
            && current < a.cruise * horizon
            && (next == NONE
                || self.ahead(a, target) - room + self.agents[next].cruise * horizon
                    > current + self.gap)
    }

    /// Advance by 1/60 s. A closure stops new entrants, including mid-change
    /// agents. Agents that crossed before activation can leave normally.
    pub fn step(&mut self, closed: bool) {
        // All decisions see the same reservations. Simultaneous entrants to
        // one lane already obey the minimum spacing in their common source.
        self.moves.clear();
        for (i, a) in self.agents.iter().enumerate() {
            if self.merge(a, closed) {
                self.moves.push(i);
            }
        }
        if !self.moves.is_empty() {
            self.changes += self.moves.len() as u64;
            for &i in &self.moves {
                let a = &mut self.agents[i];
                a.lane = 1 - a.lane;
                a.remaining = self.duration;
            }
            self.neighbors();
        }

        let dv = self.acceleration / HZ;
        for i in 0..self.agents.len() {
            let a = &self.agents[i];
            let mut speed = (a.speed + dv).min(a.cruise.max(a.speed - dv));
            for lane in 0..2 {
                if !a.occupies(lane) || a.ahead[lane] == NONE {
                    continue;
                }
                let leader = &self.agents[a.ahead[lane]];
                let slack = self.ahead(a, lane) - self.gap * 1.35;
                if leader.speed < speed {
                    speed = speed.min(leader.speed + dv + 2. * slack.max(0.));
                }
            }
            if closed && a.occupies(self.blocked) {
                let d = distance(a.phase, self.entrance, self.length);
                let stop = (if d == 0. { self.length } else { d } - self.gap * 0.5).max(0.);
                speed = speed
                    .min((2. * self.acceleration * stop).sqrt())
                    .min(stop * HZ);
            }
            self.agents[i].travel = speed / HZ;
        }

        // Each constraint points forward in circular order. Two back-to-front
        // sweeps propagate even a sudden stop through the seam. Using actual
        // leader travel allows a tightly spaced queue to accelerate together.
        for _ in 0..2 {
            for &i in self.order.iter().rev() {
                let a = &self.agents[i];
                let mut travel = a.travel;
                for lane in 0..2 {
                    if a.occupies(lane) && a.ahead[lane] != NONE {
                        let lead = &self.agents[a.ahead[lane]];
                        let slack = (self.ahead(a, lane) - self.gap * 1.35).max(0.);
                        travel = travel.min(slack + lead.travel);
                    }
                }
                self.agents[i].travel = travel;
            }
        }

        // Only agents in distinct lanes can exchange order. Check the swept
        // interval, so crossing the lap boundary alone never counts as a pass.
        for (k, &i) in self.order.iter().enumerate() {
            let a = &self.agents[i];
            if a.remaining != 0 {
                continue;
            }
            for j in 1..self.order.len() {
                let b = &self.agents[self.order[(k + j) % self.order.len()]];
                let d = distance(a.phase, b.phase, self.length);
                if d > a.travel || b.occupies(a.lane) {
                    break;
                }
                if d > 0. && a.travel >= d + b.travel {
                    self.passes += 1;
                }
            }
        }

        self.tick += 1;
        self.waiting = 0;
        for a in &mut self.agents {
            if closed && a.occupies(self.blocked) {
                let d = distance(a.phase, self.entrance, self.length);
                if d > 0. && a.travel >= d {
                    self.violations += 1;
                }
            }
            let speed = a.travel * HZ;
            a.braking = speed + 1e-9 < (a.speed + dv).min(a.cruise);
            self.waiting += usize::from(a.braking);
            a.speed = speed;
            a.s += a.travel;
            a.phase = a.s.rem_euclid(self.length);
            a.remaining = a.remaining.saturating_sub(1);
        }
        self.index();
    }

    /// Global [tick, passes, lane changes, yielding, violations].
    pub fn summary(&self) -> [f64; 5] {
        [
            self.tick as f64,
            self.passes as f64,
            self.changes as f64,
            self.waiting as f64,
            self.violations as f64,
        ]
    }

    /// [id, progress, lateral offset, speed, target side, yielding] in ID order
    /// for the half-open forward interval [start, start + span) on the loop.
    pub fn visible_rows(&self, start: f64, span: f64) -> impl Iterator<Item = [f64; 6]> + '_ {
        let start = start.rem_euclid(self.length);
        self.agents
            .iter()
            .enumerate()
            .filter(move |(_, a)| {
                span >= self.length || distance(start, a.phase, self.length) < span
            })
            .map(move |(i, a)| {
                let side = if a.lane == 0 { -1. } else { 1. };
                let t = a.remaining as f64 / self.duration as f64;
                let x = side * self.offset * (1. - 2. * t * t * (3. - 2. * t));
                [i as f64, a.s, x, a.speed, side, f64::from(a.braking)]
            })
    }

    /// Return global counters followed by the selected interval.
    pub fn read(&self, start: f64, span: f64) -> Vec<f64> {
        let mut out = self.summary().to_vec();
        if span >= self.length {
            out.reserve(self.agents.len() * 6);
        }
        for row in self.visible_rows(start, span) {
            out.extend(row);
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const OPTIONS: [f64; 8] = [1410., 3.45, 4.5, 14., 0.7, 200., 284., 1.];

    fn valid(flow: &Flow) {
        assert_eq!(flow.violations, 0);
        for a in &flow.agents {
            assert!(a.speed.is_finite() && a.speed >= 0.);
            for lane in 0..2 {
                if a.occupies(lane) {
                    assert!(
                        flow.ahead(a, lane) >= flow.gap - 1e-8,
                        "tick {}: {:?}",
                        flow.tick,
                        a
                    );
                }
            }
        }
    }

    #[test]
    fn out_of_range_progress_or_limits_are_rejected() {
        let mut opts = [100., 2., 3., 10., 1., 20., 50., 1.];
        for bad in [f64::MAX, f64::NAN, f64::INFINITY, 1e18] {
            assert!(Flow::new(&opts, &[bad, 1., 10., 0.]).is_err());
            assert!(Flow::new(&opts, &[0., 1., bad, 0.]).is_err());
            opts[1] = bad;
            assert!(Flow::new(&opts, &[]).is_err());
            opts[1] = 2.;
        }
    }

    #[test]
    fn slow_leader_across_seam_is_passed_once() {
        let mut flow = Flow::new(&OPTIONS, &[-6., -1., 54., 40., 2., -1., 41., 40.]).unwrap();
        for _ in 0..42 {
            flow.step(false);
            valid(&flow);
            assert_eq!(flow.passes, 0);
        }
        for _ in 0..180 {
            flow.step(false);
            valid(&flow);
        }
        assert_eq!((flow.changes, flow.passes), (1, 1));
        assert!(flow.agents[0].s > flow.agents[1].s);
    }

    #[test]
    fn closure_during_lane_change_stops_at_entrance_and_lets_occupants_leave() {
        let mut flow = Flow::new(
            &OPTIONS,
            &[194., -1., 54., 44., 204., -1., 41., 41., 210., 1., 50., 50.],
        )
        .unwrap();
        flow.step(false);
        assert_eq!(flow.changes, 1);
        for _ in 0..40 {
            flow.step(true);
            valid(&flow);
            assert!(flow.agents[0].s < 200.);
        }
        assert_eq!(flow.agents[0].speed, 0.);
        assert_eq!(flow.waiting, 1);
        for _ in 0..120 {
            flow.step(true);
            valid(&flow);
        }
        assert!(flow.agents[2].s > 284.);
        for _ in 0..180 {
            flow.step(false);
        }
        assert!(flow.agents[0].s > 260.);
    }

    #[test]
    fn subset_wraps_and_preserves_input_ids() {
        let agents = [2., 1., 3., 1., 100., 1., 2., 2., -4., -1., 5., 4.];
        let flow = Flow::new(&OPTIONS, &agents).unwrap();
        let window = flow.read(1406., 7.);
        assert_eq!(window.len(), 17);
        assert_eq!(
            &window[5..],
            &[0., 2., 3.45, 1., 1., 0., 2., -4., -3.45, 4., -1., 0.]
        );
        assert_eq!(flow.read(-4., 6.).len(), 11);
        assert_eq!(flow.read(0., 0.).len(), 5);
        assert_eq!(flow.read(4., 1410.).len(), 23);
        assert!(Flow::new(&OPTIONS, &[1., 1., 3., 1., -1., 1., 3., 1.]).is_err());
        assert!(Flow::new(&OPTIONS, &[f64::NAN, 1., 3., 1.]).is_err());
    }

    #[test]
    fn shuffled_grids_stay_separated_and_complete_two_laps() {
        let mut speeds = [41.7, 44.6, 47.2, 50.8, 54.3];
        let mut count = 0;
        loop {
            let mut rows = Vec::new();
            for (i, &speed) in speeds.iter().enumerate() {
                rows.extend([
                    -32. + 4.92 * (i + 1) as f64,
                    if i % 2 == 0 { -1. } else { 1. },
                    speed,
                    0.,
                ]);
            }
            let mut flow = Flow::new(&OPTIONS, &rows).unwrap();
            for tick in 0..4500 {
                flow.step((210..510).contains(&tick));
                valid(&flow);
            }
            assert!(
                flow.agents.iter().all(|a| a.s > 2820.),
                "{speeds:?} {flow:?}"
            );
            if count == 0 {
                assert_eq!(flow.passes, 0);
            }
            if count == 119 {
                assert!(flow.passes >= 10);
            }
            count += 1;
            let Some(i) = (0..4).rev().find(|&i| speeds[i] < speeds[i + 1]) else {
                break;
            };
            let j = (i + 1..5).rev().find(|&j| speeds[j] > speeds[i]).unwrap();
            speeds.swap(i, j);
            speeds[i + 1..].reverse();
        }
        assert_eq!(count, 120);
    }

    #[test]
    fn low_speed_queue_restarts_and_scales() {
        for n in [6, 100, 1000] {
            let mut options = [69.4, 1.1, 2.85, 4., 0.72, 14., 22., 1.];
            let mut rows = Vec::new();
            if n == 6 {
                for (i, (s, cruise)) in [
                    (9., 4.),
                    (9., 2.4),
                    (5.65, 4.6),
                    (5.65, 4.2),
                    (2., 3.2),
                    (35., 3.8),
                ]
                .into_iter()
                .enumerate()
                {
                    rows.extend([s, if i % 2 == 0 { 1. } else { -1. }, cruise, 0.]);
                }
            } else {
                options[0] *= n as f64 / 100.;
                options[2] = 1.25;
                for i in 0..n {
                    rows.extend([
                        9. - (i / 2) as f64 * 1.388,
                        if i % 2 == 0 { 1. } else { -1. },
                        2.6 + (i % 7) as f64 * 0.13,
                        0.,
                    ]);
                }
            }
            let mut flow = Flow::new(&options, &rows).unwrap();
            for _ in 0..210 {
                flow.step(true);
                valid(&flow);
            }
            let old = flow.read(0., options[0]);
            if n == 6 {
                assert!(flow.waiting > 0 && flow.agents[0].speed < 1e-6);
            }
            for _ in 0..360 {
                flow.step(false);
                valid(&flow);
            }
            for (i, a) in flow.agents.iter().enumerate() {
                assert!(a.s > old[6 * i + 6] + 10., "{i} {n} {a:?}");
            }
        }
    }
}
