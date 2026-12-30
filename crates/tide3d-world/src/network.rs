//! Undirected metric networks with one lane per direction.
//! Positions are in the XZ plane, speeds in metres/second. No renderer required.
use std::{borrow::Cow, sync::Arc};

mod checkpoint;
mod routes;
use routes::Routes;
pub(crate) mod regions;
pub use regions::NetworkRegions;

const CRUISE_TICKS: u8 = 8;
const NONE: usize = usize::MAX;
const RATE: f64 = crate::HZ as f64;
pub const MAX_NODES: usize = 8192;
pub const MAX_EDGES: usize = 131_072;
pub const DENSE_LIMIT: usize = 512;

#[derive(Clone, Copy, Debug)]
pub struct Start {
    pub from: usize,
    pub to: usize,
    pub progress: f64,
    pub cruise: f64,
    /// First destination. Subsequent trips alternate with the initial source.
    pub goal: usize,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Pose {
    pub id: usize,
    pub position: [f64; 2],
    pub forward: [f64; 2],
    pub speed: f64,
    pub from: usize,
    pub to: usize,
    pub goal: usize,
    /// Negative during the first half of a reserved crossing.
    pub progress: f64,
    pub trips: u64,
}

#[derive(Default, Clone, Copy, Debug, PartialEq, Eq)]
pub struct Stats {
    pub tick: u64,
    pub delivered: u64,
    pub waiting: usize,
    pub stranded: usize,
    pub rerouted: u64,
    pub occupants: usize,
    pub violations: u64,
}

struct RoadMap {
    nodes: Vec<[f64; 2]>,
    // Forward and reverse lanes occupy consecutive slots.
    lanes: Vec<Lane>,
    ids: Vec<usize>,
    // For equal integer lengths a shortest path is a minimum-hop path.
    uniform: bool,
    adjacency: Vec<Vec<usize>>,
}
#[derive(Clone, Copy)]
struct Lane {
    from: usize,
    to: usize,
    len: f64,
    unit: [f64; 2],
}

impl RoadMap {
    fn new(nodes: &[[f64; 2]], edges: &[[usize; 2]]) -> Result<Self, &'static str> {
        let n = nodes.len();
        if !(1..=MAX_NODES).contains(&n)
            || !nodes.iter().flatten().all(|x| x.abs() <= 1e6)
            || edges.len() > MAX_EDGES
            || edges.len() > n * (n - 1) / 2
        {
            return Err("Invalid network extent or size");
        }
        let mut ids = if n <= DENSE_LIMIT {
            vec![NONE; n * n]
        } else {
            Vec::new()
        };
        let mut adjacency = vec![Vec::new(); n];
        let mut lanes = Vec::with_capacity(edges.len() * 2);
        for &[a, b] in edges {
            if a >= n || b >= n || a == b {
                return Err("Invalid or repeated network edge");
            }
            let dx = nodes[b][0] - nodes[a][0];
            let dz = nodes[b][1] - nodes[a][1];
            let len = (dx * dx + dz * dz).sqrt();
            if len < 1e-6 {
                return Err("Degenerate network edge");
            }
            for (from, to, sign) in [(a, b, 1.), (b, a, -1.)] {
                if !ids.is_empty() {
                    ids[from * n + to] = lanes.len();
                }
                adjacency[from].push(lanes.len());
                lanes.push(Lane {
                    from,
                    to,
                    len,
                    unit: [sign * dx / len, sign * dz / len],
                });
            }
        }
        for outgoing in &mut adjacency {
            outgoing.sort_unstable_by_key(|&i| lanes[i].to);
            if outgoing
                .windows(2)
                .any(|p| lanes[p[0]].to == lanes[p[1]].to)
            {
                return Err("Invalid or repeated network edge");
            }
        }
        let uniform = lanes.first().is_some_and(|first| {
            first.len.fract() == 0. && lanes.iter().all(|e| e.len == first.len)
        });
        Ok(Self {
            uniform,
            adjacency,
            nodes: nodes.to_vec(),
            lanes,
            ids,
        })
    }
    #[inline]
    fn lane_id(&self, from: usize, to: usize) -> usize {
        if !self.ids.is_empty() {
            self.ids[from * self.nodes.len() + to]
        } else {
            let outgoing = &self.adjacency[from];
            outgoing
                .binary_search_by_key(&to, |&i| self.lanes[i].to)
                .map_or(NONE, |pos| outgoing[pos])
        }
    }

    fn check(&self, closed: Option<usize>) -> Result<(), &'static str> {
        if closed.is_some_and(|id| id >= self.lanes.len() / 2) {
            Err("Unknown closed edge")
        } else {
            Ok(())
        }
    }
    // The canonical key is independent of the order of simultaneous changes.
    // An already sorted slice (including the common empty case) never allocates.
    fn closures<'a>(&self, edges: &'a [usize]) -> Result<Cow<'a, [usize]>, &'static str> {
        if edges.iter().any(|&id| id >= self.lanes.len() / 2) {
            return Err("Unknown closed edge");
        }
        if edges.windows(2).all(|w| w[0] < w[1]) {
            return Ok(Cow::Borrowed(edges));
        }
        let mut sorted = edges.to_vec();
        sorted.sort_unstable();
        sorted.dedup();
        Ok(Cow::Owned(sorted))
    }
    // Build only on topology changes. Strict improvement and ascending pivot
    // IDs keep equal-cost ties identical on native, Wasm and the JS reference.
    fn routes(&self, closed: &[usize]) -> Vec<usize> {
        if self.uniform {
            return self.hop_routes(&self.adjacency, closed);
        }
        self.weighted_routes(closed)
    }

    // A FIFO search for each source costs O(V * (E + V)) on a sparse graph.
    // For a tie, Floyd-Warshall prefers the path whose highest differing
    // intermediate vertex is smaller: the smaller pivot was admitted first.
    // Rank paths with one bit per vertex, most significant word first. Only
    // use this for integral lengths so reassociating sums cannot change ties.
    fn hop_routes(&self, adj: &[Vec<usize>], closed: &[usize]) -> Vec<usize> {
        const WORDS: usize = DENSE_LIMIT / 64;
        let n = adj.len();
        let mut next = vec![NONE; n * n];
        let mut rank = vec![[0u64; WORDS]; n];
        let mut depth = vec![NONE; n];
        let mut parent = vec![NONE; n];
        let mut queue = Vec::with_capacity(n);
        for (start, row) in next.chunks_exact_mut(n).enumerate() {
            queue.clear();
            queue.push(start);
            depth.fill(NONE);
            depth[start] = 0;
            row[start] = start;
            rank[start] = [0; WORDS];
            let mut front = 0;
            while front < queue.len() {
                let i = queue[front];
                front += 1;
                // All possible predecessors have already been visited.
                if i != start {
                    let prev = parent[i];
                    row[i] = if prev == start { i } else { row[prev] };
                    rank[i] = rank[prev];
                    rank[i][WORDS - 1 - i / 64] |= 1 << (i % 64);
                }
                let d = depth[i] + 1;
                for &id in &adj[i] {
                    if closed.binary_search(&(id / 2)).is_ok() {
                        continue;
                    }
                    let j = self.lanes[id].to;
                    if depth[j] == NONE {
                        depth[j] = d;
                        parent[j] = i;
                        queue.push(j);
                    } else if depth[j] == d && rank[i] < rank[parent[j]] {
                        parent[j] = i;
                    }
                }
            }
        }
        next
    }

    fn weighted_routes(&self, closed: &[usize]) -> Vec<usize> {
        let n = self.nodes.len();
        let mut cost = vec![f64::INFINITY; n * n];
        let mut next = vec![NONE; n * n];
        for i in 0..n {
            cost[i * n + i] = 0.;
            next[i * n + i] = i;
        }
        for (id, e) in self.lanes.iter().enumerate() {
            if closed.binary_search(&(id / 2)).is_err() {
                cost[e.from * n + e.to] = e.len;
                next[e.from * n + e.to] = e.to;
            }
        }
        for k in 0..n {
            for i in 0..n {
                let d = cost[i * n + k];
                if !d.is_finite() {
                    continue;
                }
                for j in 0..n {
                    let alt = d + cost[k * n + j];
                    if alt < cost[i * n + j] {
                        cost[i * n + j] = alt;
                        next[i * n + j] = next[i * n + k];
                    }
                }
            }
        }
        next
    }
}

#[derive(Clone)]
struct Agent {
    home: usize,
    away: usize,
    goal: usize,
    lane: usize,
    previous: usize,
    p: f64,
    distance: f64, // Unobstructed travel per fixed tick.
    speed: f64,
    age: u64,
    trips: u64,
}
impl Agent {
    fn target(&self, node: usize) -> usize {
        if node != self.goal {
            self.goal
        } else if node == self.home {
            self.away
        } else {
            self.home
        }
    }
}

// No overtaking on one lane. Only the front can leave and all arrivals
// join the tail, so a junction grant requires constant work and no sorting.
#[derive(Clone, Copy)]
struct Neighbours {
    ahead: usize,
    behind: usize,
}

#[derive(Clone)]
struct Queues {
    tail: Vec<usize>,
    links: Vec<Neighbours>,
}

impl Queues {
    fn new(agents: &[Agent], lanes: usize, gap: f64) -> Result<Self, &'static str> {
        let mut queues = Self {
            tail: vec![NONE; lanes],
            links: vec![
                Neighbours {
                    ahead: NONE,
                    behind: NONE
                };
                agents.len()
            ],
        };
        let mut order: Vec<_> = (0..agents.len()).collect();
        order.sort_unstable_by(|&i, &j| {
            let a = &agents[i];
            let b = &agents[j];
            a.lane
                .cmp(&b.lane)
                .then_with(|| b.p.total_cmp(&a.p))
                .then(i.cmp(&j))
        });
        for i in order {
            let a = &agents[i];
            let ahead = queues.tail[a.lane];
            if ahead != NONE && agents[ahead].p - a.p - gap < -1e-9 {
                return Err("Network agents start too close");
            }
            queues.push(a.lane, i);
        }
        Ok(queues)
    }
    fn push(&mut self, lane: usize, i: usize) {
        let ahead = self.tail[lane];
        self.tail[lane] = i;
        if ahead != NONE {
            self.links[ahead].behind = i;
        }
        self.links[i] = Neighbours {
            ahead,
            behind: NONE,
        };
    }
    fn transfer(&mut self, i: usize, from: usize, to: usize) {
        let Neighbours { ahead, behind } = self.links[i];
        debug_assert_eq!(ahead, NONE);
        if behind == NONE {
            self.tail[from] = NONE;
        } else {
            self.links[behind].ahead = NONE;
        }
        self.push(to, i);
    }
}

#[derive(Clone)]
pub struct Network {
    // Cloning a world forks only its mutable state. Region templates can
    // share the map, lane index and all-pairs route tables.
    map: Arc<RoadMap>,
    agents: Vec<Agent>,
    identities: Option<Arc<checkpoint::Identities>>,
    gap: f64,
    offset: f64,
    closed: Vec<usize>,
    next: Arc<Routes>,
    connected: bool,
    stats: Stats,
    moving: usize,
    // Optional, purely derived hints. They never participate in snapshots.
    interest: Option<[f64; 4]>,
    cruise: Vec<u8>,
    cruising: usize,
    // Keep the open plan plus the most recent closure, never one per edge.
    cached: Option<(Vec<usize>, Arc<Routes>)>,
    queues: Queues,
    free: Vec<f64>,
    busy: Vec<bool>,
    winner: Vec<usize>,
}

impl Network {
    pub fn new(
        nodes: &[[f64; 2]],
        edges: &[[usize; 2]],
        starts: &[Start],
        offset: f64,
        gap: f64,
    ) -> Result<Self, &'static str> {
        let map = RoadMap::new(nodes, edges)?;
        let n = nodes.len();
        if starts.len() > 100_000
            || !(1e-6..=1e6).contains(&gap)
            || !(0.0..gap).contains(&offset)
            || (!starts.is_empty() && map.lanes.iter().any(|e| e.len < gap * 3.))
        {
            return Err("Invalid network offset, gap, edge length or population");
        }
        let mut agents = Vec::with_capacity(starts.len());
        for &Start {
            from,
            to,
            goal,
            progress,
            cruise,
        } in starts
        {
            if from >= n
                || to >= n
                || goal >= n
                || goal == from
                || !(cruise > 0. && cruise <= gap * RATE)
            {
                return Err("Invalid network agent");
            }
            let lane = map.lane_id(from, to);
            if lane == NONE || !(gap..=map.lanes[lane].len - gap).contains(&progress) {
                return Err("Expected a lane and space before both junctions");
            }
            agents.push(Agent {
                home: from,
                away: goal,
                goal,
                lane,
                previous: lane,
                p: progress,
                distance: cruise / RATE,
                speed: cruise,
                age: 0,
                trips: 0,
            });
        }
        let queues = Queues::new(&agents, map.lanes.len(), gap)?;
        let next = map.plan(&[]);
        let mut world = Self {
            queues,
            identities: None,
            cached: None,
            free: vec![0.; agents.len()],
            busy: vec![false; n],
            winner: vec![NONE; n],

            agents,
            gap,
            offset,
            closed: Vec::new(),
            connected: next.connected(&map),
            next,
            map: Arc::new(map),
            moving: 0,
            interest: None,
            cruise: Vec::new(),
            cruising: 0,
            stats: Stats::default(),
        };
        world.stats.stranded = world
            .agents
            .iter()
            .filter(|a| world.next.stranded(&world.map, a))
            .count();
        Ok(world)
    }
    /// Warm the single detour slot while all roads are open. An active
    /// closure reserves this slot for reopening, so leave it untouched.
    /// This never changes traffic, time, or the currently active routes.
    pub fn prepare_route(&mut self, closed: Option<usize>) -> Result<(), &'static str> {
        self.prepare_closures(closed.as_slice())
    }

    /// Warm a complete detour plan without imposing the restrictions yet.
    pub fn prepare_closures(&mut self, edges: &[usize]) -> Result<(), &'static str> {
        let edges = self.map.closures(edges)?;
        if self.closed.is_empty()
            && !edges.is_empty()
            && !self
                .cached
                .as_ref()
                .is_some_and(|(key, _)| key == edges.as_ref())
        {
            let table = self.map.plan(&edges);
            self.cached = Some((edges.into_owned(), table));
        }
        Ok(())
    }

    fn next_hops(&self, closed: &[usize]) -> Result<Arc<Routes>, &'static str> {
        let closed = self.map.closures(closed)?;
        if closed.as_ref() == self.closed {
            return Ok(self.next.clone());
        }
        if let Some((key, table)) = &self.cached
            && key == closed.as_ref()
        {
            return Ok(table.clone());
        }
        Ok(self.map.plan(&closed))
    }

    /// One directed lane per (source, goal) pair, in row-major order.
    /// Each edge has forward and reverse IDs 2*i and 2*i+1. A diagonal
    /// or unreachable pair has no outgoing lane and uses u32::MAX.
    pub fn next_lanes(&self, closed: Option<usize>) -> Result<Vec<u32>, &'static str> {
        self.next_lanes_avoiding(closed.as_slice())
    }

    /// As [Self::next_lanes], with multiple undirected edges excluded.
    pub fn next_lanes_avoiding(&self, closed: &[usize]) -> Result<Vec<u32>, &'static str> {
        let n = self.map.nodes.len();
        let plan = self.next_hops(closed)?;
        let Routes::Dense(table) = plan.as_ref() else {
            return Err("Use path() above the all-pairs limit of 512 nodes");
        };
        Ok(table
            .iter()
            .enumerate()
            .map(|(i, &hop)| {
                if hop == NONE || i / n == hop {
                    u32::MAX
                } else {
                    self.map.ids[i / n * n + hop] as u32
                }
            })
            .collect())
    }

    /// Compute a path without altering the active closure or agent state.
    pub fn route(
        &self,
        from: usize,
        to: usize,
        closed: Option<usize>,
    ) -> Result<Vec<usize>, &'static str> {
        self.route_avoiding(from, to, closed.as_slice())
    }

    /// Preview an end-to-end route regardless of which parts of the map are rendered.
    pub fn route_avoiding(
        &self,
        from: usize,
        to: usize,
        closed: &[usize],
    ) -> Result<Vec<usize>, &'static str> {
        let n = self.map.nodes.len();
        if from >= n || to >= n {
            return Err("Unknown network node");
        }
        self.next_hops(closed)?.path(&self.map, from, to)
    }
    /// Close the undirected edge by its insertion index, or reopen all.
    /// Existing reservations may clear. Every junction grants at most one
    /// entering vehicle, favouring the longest wait then the lowest ID.
    pub fn step(&mut self, closed: Option<usize>) -> Result<Stats, &'static str> {
        self.step_closed(closed.as_slice())
    }

    /// Replace the full closure set atomically at a fixed-step boundary.
    /// Existing reservations may clear. An empty slice reopens every edge.
    pub fn step_closed(&mut self, closed: &[usize]) -> Result<Stats, &'static str> {
        self.step_with(closed, |_, _, _| {})
    }

    /// Step with a world-space interest rectangle [min_x, min_z, max_x, max_z].
    /// This only affects the work schedule. Movement and grants remain exact.
    pub fn step_in(&mut self, closed: &[usize], view: [f64; 4]) -> Result<Stats, &'static str> {
        if !(view[0] <= view[2] && view[1] <= view[3]) {
            return Err("Invalid network window");
        }
        self.step_by(closed, Some(view), |_, _, _| {})
    }

    /// Number of agents that used the free-cruise tier on the last step.
    pub fn cruising(&self) -> usize {
        self.cruising
    }

    fn step_with(
        &mut self,
        closed: &[usize],
        publish: impl FnMut(usize, &Agent, &Projection<'_>),
    ) -> Result<Stats, &'static str> {
        self.step_by(closed, None, publish)
    }

    // The final phase commits each agent once. Later grants only change queue
    // links, so a consumer can project this pose immediately, without another
    // traversal. A simulation-only step has an empty, monomorphized callback.
    fn step_by(
        &mut self,
        closed: &[usize],
        interest: Option<[f64; 4]>,
        mut publish: impl FnMut(usize, &Agent, &Projection<'_>),
    ) -> Result<Stats, &'static str> {
        let closed = self.map.closures(closed)?;
        if closed.as_ref() != self.closed {
            let next = match self.cached.take() {
                Some((key, table)) if key == closed.as_ref() => table,
                previous => {
                    self.cached = previous;
                    self.map.plan(&closed)
                }
            };
            if !closed.is_empty() {
                self.stats.rerouted += self.next.changes(&next, &self.map, &self.agents);
            }
            // The graph is undirected. Reachability from one node suffices
            // to skip per-agent stranded lookups while it stays connected.
            self.connected = next.connected(&self.map);
            let old = std::mem::replace(&mut self.next, next);
            let old_edges = std::mem::replace(&mut self.closed, closed.into_owned());
            if old_edges.is_empty() || self.closed.is_empty() {
                self.cached = Some((old_edges, old));
            }
        }
        let map = &self.map;
        self.winner.fill(NONE);
        self.cruising = 0;
        if interest != self.interest {
            self.interest = interest;
            if interest.is_some() {
                self.cruise.resize(self.agents.len(), 0);
                self.cruise.fill(0);
            }
        }
        // Decide from one snapshot. Reserve enough exit space to clear the
        // junction before entering, even if the downstream queue is stopped.
        for (i, a) in self.agents.iter().enumerate() {
            if let Some(view) = interest {
                if self.cruise[i] == 0 && self.can_cruise(i, view) {
                    self.cruise[i] = CRUISE_TICKS;
                }
                if self.cruise[i] > 0 {
                    self.cruising += 1;
                    continue;
                }
            }
            let e = map.lanes[a.lane];
            let ahead = self.queues.links[i].ahead;
            let mut d = a.distance;
            if ahead != NONE {
                d = d.min((self.agents[ahead].p - a.p - self.gap).max(0.));
            }
            self.free[i] = d;
            if a.p + d <= e.len - self.gap || self.busy[e.to] {
                continue;
            }
            let next = self.next.hop(map, a);
            if next == NONE {
                continue;
            }
            let last = self.queues.tail[map.lane_id(e.to, next)];
            if last != NONE && self.agents[last].p < 2. * self.gap {
                continue;
            }
            let w = self.winner[e.to];
            // Unnamed worlds break ties by slot. A named world must make
            // the same choice even after a different declaration order.
            if w == NONE
                || a.age > self.agents[w].age
                || (a.age == self.agents[w].age
                    && self
                        .identities
                        .as_ref()
                        .is_some_and(|ids| ids.precedes(i, w)))
            {
                self.winner[e.to] = i;
            }
        }
        self.busy.fill(false);
        self.stats.tick += 1;
        self.moving = 0;
        self.stats.waiting = 0;
        self.stats.stranded = 0;
        self.stats.occupants = 0;
        let projection = Projection {
            map,
            gap: self.gap,
            offset: self.offset,
        };
        for (i, a) in self.agents.iter_mut().enumerate() {
            let e = map.lanes[a.lane];
            let mut d = self.free[i];
            if interest.is_some() && self.cruise[i] > 0 {
                self.cruise[i] -= 1;
                d = a.distance;
                a.p += d;
            } else if self.winner[e.to] == i {
                let next = self.next.hop(map, a);
                a.previous = a.lane;
                a.lane = map.lane_id(e.to, next);
                self.queues.transfer(i, a.previous, a.lane);
                a.p = a.p + d - e.len;
                if self.closed.binary_search(&(a.lane / 2)).is_ok() {
                    self.stats.violations += 1;
                }
                if e.to == a.goal {
                    a.goal = a.target(e.to);
                    a.trips += 1;
                    self.stats.delivered += 1;
                }
            } else {
                d = d.min((e.len - self.gap - a.p).max(0.));
                a.p += d;
            }
            if a.p < self.gap {
                self.busy[map.lanes[a.lane].from] = true;
            }
            a.speed = d * RATE;
            self.moving += usize::from(a.speed > 1e-7);
            if d + 1e-9 < a.distance {
                a.age += 1;
                self.stats.waiting += 1;
            } else {
                a.age = 0;
            }
            if !self.connected {
                self.stats.stranded += usize::from(self.next.stranded(map, a));
            }
            self.stats.occupants += usize::from(self.closed.binary_search(&(a.lane / 2)).is_ok());
            publish(i, a, &projection);
        }
        Ok(self.stats)
    }
    // No overtaking or mid-lane joins: new entrants are always behind us.
    // Even a full stop by the leader cannot affect a free segment. Leave
    // floating point slack for the repeated additions used by normal steps.
    fn can_cruise(&self, i: usize, [x0, z0, x1, z1]: [f64; 4]) -> bool {
        let a = &self.agents[i];
        let e = self.map.lanes[a.lane];
        let delta = a.distance * f64::from(CRUISE_TICKS) + e.len * 32. * f64::EPSILON;
        let ahead = self.queues.links[i].ahead;
        if a.p < self.gap
            || a.p + delta >= e.len - self.gap
            || (ahead != NONE && self.agents[ahead].p - a.p <= self.gap + delta)
        {
            return false;
        }
        let [x, z] = self.map.nodes[e.from];
        let [dx, dz] = e.unit;
        let x = x - dz * self.offset + dx * a.p;
        let z = z + dx * self.offset + dz * a.p;
        // Near a large origin, one projection ulp can exceed the distance
        // travelled in a tick. Never cull a rounded, on-boundary position.
        let delta = delta + (x.abs() + z.abs() + self.offset + e.len) * 8. * f64::EPSILON;
        x + delta < x0 || x - delta > x1 || z + delta < z0 || z - delta > z1
    }

    pub fn stats(&self) -> Stats {
        self.stats
    }

    /// Agents with positive longitudinal speed on the last tick, ignoring
    /// sub-micrometre floating point noise (threshold 1e-7 m/s).
    pub fn moving(&self) -> usize {
        self.moving
    }

    /// All positions in stable ID order. Observing poses never advances time.
    #[inline]
    pub fn poses(&self) -> impl Iterator<Item = Pose> + '_ {
        (0..self.agents.len()).map(|id| self.pose(id))
    }
    /// Intersect the current state with a presentation window. The free
    /// segment certificate is useful only for exactly the same bounds.
    pub fn poses_in(&self, view: [f64; 4]) -> impl Iterator<Item = Pose> + '_ {
        let skip = self.interest == Some(view);
        let [x0, z0, x1, z1] = view;
        (0..self.agents.len()).filter_map(move |i| {
            if skip && self.cruise[i] > 0 {
                return None;
            }
            let pose = self.pose(i);
            let [x, z] = pose.position;
            (x >= x0 && x <= x1 && z >= z0 && z <= z1).then_some(pose)
        })
    }

    #[inline]
    fn pose(&self, id: usize) -> Pose {
        Projection {
            map: &self.map,
            gap: self.gap,
            offset: self.offset,
        }
        .pose(id, &self.agents[id])
    }
}

struct Projection<'a> {
    map: &'a RoadMap,
    gap: f64,
    offset: f64,
}

impl Projection<'_> {
    #[inline]
    fn pose(&self, id: usize, a: &Agent) -> Pose {
        let lane = self.map.lanes[a.lane];
        let at = self.map.nodes[lane.from];
        let u = lane.unit;
        let (position, forward) = if a.p >= self.gap {
            (
                [
                    at[0] - u[1] * self.offset + u[0] * a.p,
                    at[1] + u[0] * self.offset + u[1] * a.p,
                ],
                u,
            )
        } else {
            let v = self.map.lanes[a.previous].unit;
            self.crossing(at, v, u, a.p)
        };
        Pose {
            id,
            position,
            forward,
            speed: a.speed,
            from: lane.from,
            to: lane.to,
            goal: a.goal,
            progress: a.p,
            trips: a.trips,
        }
    }
    /// A cubic curve joins lane offsets at a turn or a U-turn. The clock
    /// traverses the reserved interval uniformly, not by arc length.
    #[inline]
    fn crossing(&self, at: [f64; 2], v: [f64; 2], u: [f64; 2], p: f64) -> ([f64; 2], [f64; 2]) {
        let t = (p + self.gap) / (self.gap * 2.);
        let s = 1. - t;
        let b = [at[0] - v[1] * self.offset, at[1] + v[0] * self.offset];
        let c = [at[0] - u[1] * self.offset, at[1] + u[0] * self.offset];
        let mut pos = [0.; 2];
        let mut dir = [0.; 2];
        for i in 0..2 {
            let a = b[i] - v[i] * self.gap;
            let d = c[i] + u[i] * self.gap;
            pos[i] = s * s * s * a + 3. * s * s * t * b[i] + 3. * s * t * t * c[i] + t * t * t * d;
            dir[i] = 3. * s * s * (b[i] - a) + 6. * s * t * (c[i] - b[i]) + 3. * t * t * (d - c[i]);
        }
        let len = (dir[0] * dir[0] + dir[1] * dir[1]).sqrt();
        (
            pos,
            if len < 1e-9 {
                u
            } else {
                [dir[0] / len, dir[1] / len]
            },
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn start(from: usize, to: usize, goal: usize) -> Start {
        Start {
            from,
            to,
            goal,
            progress: 10.,
            cruise: 12.,
        }
    }

    #[test]
    fn equal_length_ties_match_weighted_routes_even_across_rank_words() {
        // Shuffle node IDs and edge order: first-discovered BFS routes
        // would differ from Floyd's strict-pivot ties on this graph.
        let mut nodes = [[0.; 2]; 132];
        let mut edges = Vec::new();
        let shuffle = |i: usize| i * 47 % 132;
        for i in 0..132 {
            nodes[shuffle(i)] = [(i % 12) as f64, (i / 12) as f64];
            if i % 12 != 11 {
                edges.push([shuffle(i + 1), shuffle(i)]);
            }
            if i < 120 {
                edges.push([shuffle(i), shuffle(i + 12)]);
            }
        }
        edges.reverse();
        let map = RoadMap::new(&nodes, &edges).unwrap();
        assert!(map.uniform);
        for closed in [&[][..], &[18], &[115], &[2, 44, 115]] {
            assert_eq!(map.routes(closed), map.weighted_routes(closed));
        }
        // Equal non-integral costs stay on the weighted path. Different
        // summation orders could break floating-point ties.
        for [x, z] in &mut nodes {
            *x *= 0.5;
            *z *= 0.5;
        }
        assert!(!RoadMap::new(&nodes, &edges).unwrap().uniform);
    }

    #[test]
    fn route_preview_keeps_time_and_current_traffic_and_reuses_the_detour() {
        let nodes = [[0., 0.], [20., 0.], [40., 0.]];
        let edges = [[0, 1], [1, 2]];
        let mut net = Network::new(&nodes, &edges, &[start(0, 1, 2)], 1., 4.).unwrap();
        let original = Arc::as_ptr(&net.next);
        let initial = net.stats();
        let position = net.poses().next().unwrap().position;
        net.prepare_route(Some(1)).unwrap();
        let detour = Arc::as_ptr(&net.cached.as_ref().unwrap().1);
        net.prepare_route(None).unwrap();
        net.prepare_route(Some(1)).unwrap();
        assert!(net.prepare_route(Some(2)).is_err());
        let x = u32::MAX;
        assert_eq!(net.next_lanes(None).unwrap(), [x, 0, 0, 1, x, 2, 3, 3, x]);
        assert_eq!(
            net.next_lanes(Some(1)).unwrap(),
            [x, 0, x, 1, x, x, x, x, x]
        );
        assert_eq!(net.route(0, 2, None).unwrap(), [0, 1, 2]);
        assert!(net.route(0, 2, Some(1)).unwrap().is_empty());
        assert_eq!(net.stats(), initial);
        assert_eq!(net.poses().next().unwrap().position, position);
        assert_eq!(Arc::as_ptr(&net.next), original);
        net.step(Some(1)).unwrap();
        assert_eq!(Arc::as_ptr(&net.next), detour);
        let blocked = net.stats();
        net.prepare_route(Some(0)).unwrap();
        assert_eq!(net.stats(), blocked);
        assert_eq!(Arc::as_ptr(&net.next), detour);
        assert_eq!(net.closed, [1]);
        net.step(None).unwrap();
        assert_eq!(Arc::as_ptr(&net.next), original);
        net.prepare_route(Some(0)).unwrap();
        assert_eq!(net.cached.as_ref().unwrap().0, [0]);
    }

    #[test]
    fn repeated_closures_reuse_only_the_open_and_last_detour_plans() {
        let nodes = [[0., 0.], [1., 0.], [2., 0.], [10., 0.]];
        let edges = [[0, 1], [1, 2], [2, 3]];
        let mut net = Network::new(&nodes, &edges, &[], 1., 4.).unwrap();
        let open = Arc::as_ptr(&net.next);
        net.step(Some(0)).unwrap();
        assert_eq!(net.route(1, 3, Some(0)).unwrap(), [1, 2, 3]);
        net.step(Some(1)).unwrap();
        let last_detour = Arc::as_ptr(&net.next);
        assert_eq!(net.route(0, 3, None).unwrap(), [0, 1, 2, 3]);
        assert!(net.route(1, 3, Some(1)).unwrap().is_empty());
        net.step(None).unwrap();
        assert_eq!(open, Arc::as_ptr(&net.next));
        net.step(Some(1)).unwrap();
        assert_eq!(last_detour, Arc::as_ptr(&net.next));
        net.step(Some(0)).unwrap();
        assert_eq!(net.route(1, 3, Some(0)).unwrap(), [1, 2, 3]);
        net.step(None).unwrap();
        assert_eq!(open, Arc::as_ptr(&net.next));
    }

    #[test]
    fn metric_shortest_route_detours_both_directions_and_disconnected_nodes() {
        // The two-edge path is longer than the three-edge path.
        let nodes = [
            [0., 0.],
            [20., 0.],
            [40., 0.],
            [60., 0.],
            [30., 50.],
            [-20., 0.],
        ];
        let edges = [[0, 1], [1, 2], [2, 3], [0, 4], [4, 3]];
        let mut net = Network::new(&nodes, &edges, &[start(0, 1, 3)], 1.35, 4.).unwrap();
        assert_eq!(net.route(0, 3, None).unwrap(), [0, 1, 2, 3]);
        assert_eq!(net.route(3, 0, Some(1)).unwrap(), [3, 4, 0]);
        assert_eq!(net.route(0, 3, Some(1)).unwrap(), [0, 4, 3]);
        assert_eq!(net.route(3, 3, None).unwrap(), [3]);
        assert!(net.route(0, 5, None).unwrap().is_empty());
        assert_eq!(net.stats(), Stats::default());
        assert_eq!(net.step(Some(1)).unwrap().rerouted, 1);
        for _ in 0..1000 {
            let s = net.step(Some(1)).unwrap();
            assert_eq!((s.rerouted, s.occupants, s.violations), (1, 0, 0));
        }
        assert!(net.stats().delivered > 0);
        assert!(net.route(0, 6, None).is_err());
        let s = net.stats();
        assert!(net.step(Some(5)).is_err());
        assert_eq!(s, net.stats());
    }

    #[test]
    fn simultaneous_cuts_across_districts_wait_restore_and_resume_without_replanning() {
        let nodes = [
            [-40., 0.],
            [-20., 0.],
            [0., 0.],
            [20., 0.],
            [40., 0.],
            [0., 20.],
        ];
        let edges = [[0, 1], [1, 2], [2, 3], [3, 4], [1, 5], [5, 3]];
        let make = |starts: &[Start]| Network::new(&nodes, &edges, starts, 1., 4.).unwrap();
        let starts = [start(0, 1, 4), start(4, 3, 0)];
        let mut net = make(&starts);
        net.identify(&["a", "b"], None).unwrap();
        let open = Arc::as_ptr(&net.next);
        assert_eq!(net.route_avoiding(0, 4, &[1, 2]).unwrap(), [0, 1, 5, 3, 4]);
        assert!(net.route_avoiding(4, 0, &[5, 1]).unwrap().is_empty());
        net.prepare_closures(&[5, 1]).unwrap();
        let cached = Arc::as_ptr(&net.cached.as_ref().unwrap().1);
        for tick in 0..180 {
            let cuts = if tick % 2 == 0 {
                &[1, 5][..]
            } else {
                &[5, 1, 1]
            };
            let stats = net.step_closed(cuts).unwrap();
            assert_eq!(
                (stats.stranded, stats.violations, stats.delivered),
                (2, 0, 0)
            );
            assert_eq!(Arc::as_ptr(&net.next), cached);
        }
        assert_eq!(net.stats().waiting, 2);
        let save = net.snapshot().unwrap();
        assert!(net.step_closed(&[1, 6]).is_err());
        assert_eq!(net.snapshot().unwrap(), save);
        let mut restored = make(&[starts[1], starts[0]]);
        restored.identify(&["b", "a"], Some(&save)).unwrap();
        assert_eq!(restored.stats(), net.stats());
        assert_eq!(restored.snapshot().unwrap(), save);
        for _ in 0..600 {
            let stats = net.step(None).unwrap();
            assert_eq!(open, Arc::as_ptr(&net.next));
            assert_eq!(restored.step_closed(&[]).unwrap(), stats);
            assert_eq!(stats.violations, 0);
        }
        assert!(net.poses().all(|agent| agent.trips > 0));
        assert_eq!(net.snapshot(), restored.snapshot());
    }

    #[test]
    fn bridge_closure_queues_both_ways_and_reopens() {
        let nodes = [[0., 0.], [20., 0.], [40., 0.], [60., 0.]];
        let mut net = Network::new(
            &nodes,
            &[[0, 1], [1, 2], [2, 3]],
            &[start(0, 1, 3), start(3, 2, 0), start(1, 2, 3)],
            1.35,
            4.,
        )
        .unwrap();
        assert!(net.route(3, 0, Some(1)).unwrap().is_empty());
        let first = net.step(Some(1)).unwrap();
        assert_eq!((first.occupants, first.stranded), (1, 2));
        for _ in 0..120 {
            net.step(Some(1)).unwrap();
        }
        let s = net.stats();
        assert_eq!((s.occupants, s.violations), (0, 0));
        let mut queue = net.poses();
        let left = queue.next().unwrap();
        let right = queue.next().unwrap();
        assert_eq!((left.speed, right.speed), (0., 0.));
        assert_eq!(left.position, [16., 1.35]);
        assert_eq!(right.position, [44., -1.35]);
        assert_eq!(left.forward, [1., 0.]);
        assert_eq!(right.forward, [-1., 0.]);
        drop(queue);
        for _ in 0..600 {
            net.step(None).unwrap();
        }
        assert_eq!(net.stats().stranded, 0);
        assert!(net.poses().all(|a| a.trips > 0));
    }

    #[test]
    fn reservation_arbitrates_ties_and_preserves_direction_at_corners() {
        let nodes = [[-20., 0.], [0., 0.], [0., 20.], [0., -20.], [20., 0.]];
        let mut net = Network::new(
            &nodes,
            &[[0, 1], [1, 2], [3, 1], [1, 4]],
            &[start(0, 1, 2), start(3, 1, 4)],
            1.35,
            4.,
        )
        .unwrap();
        let mut previous = net.poses().map(|a| a.position).collect::<Vec<_>>();
        let mut first = None;
        for _ in 0..700 {
            net.step(None).unwrap();
            let mut crossing = false;
            for pose in net.poses() {
                if pose.from == 1 && pose.progress < 4. {
                    first.get_or_insert(pose.id);
                    assert!(!crossing);
                    crossing = true;
                }
                let [u, v] = pose.forward;
                assert!((u * u + v * v - 1.).abs() < 1e-10);
                let [x, z] = pose.position;
                let [px, pz] = previous[pose.id];
                assert!((px - x).hypot(pz - z) < 0.4);
                previous[pose.id] = pose.position;
            }
        }
        assert_eq!(first, Some(0));
        assert!(net.poses().all(|a| a.trips >= 3));
    }

    #[test]
    fn network_rejects_invalid_graph_and_spawns() {
        let nodes = [[0., 0.], [20., 0.]];
        let edges = [[0, 1]];
        let a = start(0, 1, 1);
        assert!(Network::new(&[], &[], &[], 1., 4.).is_err());
        assert!(Network::new(&nodes, &[[0, 1], [1, 0]], &[], 1., 4.).is_err());
        assert!(Network::new(&nodes, &[[0, 0]], &[], 1., 4.).is_err());
        assert!(Network::new(&nodes, &[[0, 2]], &[], 1., 4.).is_err());
        assert!(Network::new(&nodes, &edges, &[a, a], 1., 4.).is_err());
        assert!(Network::new(&nodes, &edges, &[a], 1., 7.).is_err());
        for invalid in [
            Start { from: 33, ..a },
            Start { goal: 0, ..a },
            Start {
                cruise: f64::NAN,
                ..a
            },
            Start { cruise: 300., ..a },
            Start {
                progress: 16.1,
                ..a
            },
        ] {
            assert!(Network::new(&nodes, &edges, &[invalid], 1., 4.).is_err());
        }
    }

    #[test]
    fn hundred_agents_maintain_headways_and_deliver_across_topology_changes() {
        let mut nodes = Vec::new();
        let mut edges = Vec::new();
        for i in 0..81 {
            nodes.push([(i % 9) as f64 * 20., (i / 9) as f64 * 20.]);
            if i % 9 < 8 {
                edges.push([i, i + 1]);
            }
            if i < 72 {
                edges.push([i, i + 9]);
            }
        }
        let fleet = (0..100)
            .map(|i| {
                let [a, b] = edges[(i * 47) % edges.len()];
                let (from, to) = if i % 2 == 0 { (a, b) } else { (b, a) };
                let goal = (from + if i % 3 == 0 { 20 } else { 8 }) % nodes.len();
                Start {
                    cruise: 8. + (i % 6) as f64,
                    ..start(from, to, goal)
                }
            })
            .collect::<Vec<_>>();
        let mut net = Network::new(&nodes, &edges, &fleet, 1.35, 4.).unwrap();
        let mut seen = [false; 81];
        let mut last = vec![0f64; edges.len() * 2];
        let mut halfway = 0;
        for t in 0..3600 {
            let s = net.step((300..1500).contains(&t).then_some(76)).unwrap();
            assert_eq!((s.stranded, s.violations), (0, 0));
            if t == 1500 {
                halfway = s.delivered;
            }
            seen.fill(false);
            last.fill(f64::INFINITY);
            for (id, a) in net.agents.iter().enumerate() {
                let q = &net.queues;
                let link = q.links[id];
                if link.ahead != NONE {
                    let front = &net.agents[link.ahead];
                    assert_eq!(front.lane, a.lane);
                    assert_eq!(q.links[link.ahead].behind, id);
                    assert!(front.p - a.p >= 4. - 1e-9);
                }
                if link.behind == NONE {
                    assert_eq!(q.tail[a.lane], id);
                }
                last[a.lane] = last[a.lane].min(a.p);
                if a.p < 4. {
                    let j = net.map.lanes[a.lane].from;
                    assert!(!seen[j]);
                    seen[j] = true;
                }
            }
            assert_eq!(seen[..], net.busy);
            for (&tail, &p) in net.queues.tail.iter().zip(&last) {
                if tail == NONE {
                    assert!(p.is_infinite());
                } else {
                    assert_eq!(net.agents[tail].p, p);
                }
            }
        }
        let s = net.stats();
        assert!(halfway > 0 && s.delivered > halfway + 100);
        assert_eq!(net.poses().map(|p| p.trips).sum::<u64>(), s.delivered);
    }
}
