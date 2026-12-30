//! Small road networks keep their exact all-pairs tie rules. A larger graph
//! stores adjacency, component labels and a bounded set of destination trees.
use super::{Agent, DENSE_LIMIT, NONE, RoadMap};
use std::{
    cmp::Reverse,
    collections::{BinaryHeap, VecDeque},
    sync::{Arc, Mutex},
};

const TREE_LIMIT: usize = 128;

pub(super) enum Routes {
    Dense(Vec<usize>),
    Sparse(Sparse),
}

impl RoadMap {
    pub(super) fn plan(&self, closed: &[usize]) -> Arc<Routes> {
        Arc::new(if self.nodes.len() <= DENSE_LIMIT {
            Routes::Dense(self.routes(closed))
        } else {
            Routes::Sparse(Sparse::new(self, closed))
        })
    }
}

impl Routes {
    pub(super) fn connected(&self, map: &RoadMap) -> bool {
        match self {
            Self::Dense(rows) => !rows[..map.nodes.len()].contains(&NONE),
            Self::Sparse(s) => s.component.iter().all(|&id| id == 0),
        }
    }

    #[inline]
    pub(super) fn stranded(&self, map: &RoadMap, agent: &Agent) -> bool {
        let from = map.lanes[agent.lane].to;
        let to = agent.target(from);
        match self {
            Self::Dense(rows) => rows[from * map.nodes.len() + to] == NONE,
            Self::Sparse(s) => s.component[from] != s.component[to],
        }
    }

    #[inline]
    pub(super) fn hop(&self, map: &RoadMap, agent: &Agent) -> usize {
        let from = map.lanes[agent.lane].to;
        let goal = agent.target(from);
        match self {
            Self::Dense(rows) => rows[from * map.nodes.len() + goal],
            Self::Sparse(s) if s.component[from] != s.component[goal] => NONE,
            Self::Sparse(s) => s.tree(map, goal)[from] as usize,
        }
    }

    /// A closure can affect every trip, including those outside the view.
    /// Group sparse queries before touching either bounded cache. A sequence
    /// of interleaved goals longer than TREE_LIMIT must not flood the entire
    /// graph twice per agent on the same step.
    pub(super) fn changes(&self, next: &Self, map: &RoadMap, agents: &[Agent]) -> u64 {
        let (Self::Sparse(old), Self::Sparse(new)) = (self, next) else {
            return agents
                .iter()
                .filter(|a| {
                    let before = self.hop(map, a);
                    let after = next.hop(map, a);
                    before != NONE && after != NONE && before != after
                })
                .count() as u64;
        };
        let mut queries: Vec<_> = agents
            .iter()
            .filter_map(|a| {
                let from = map.lanes[a.lane].to;
                let goal = a.target(from);
                (old.component[from] == old.component[goal]
                    && new.component[from] == new.component[goal])
                    .then_some((goal, from))
            })
            .collect();
        queries.sort_unstable_by_key(|q| q.0);
        queries
            .chunk_by(|a, b| a.0 == b.0)
            .map(|group| {
                let goal = group[0].0;
                let before = old.tree(map, goal);
                let after = new.tree(map, goal);
                group
                    .iter()
                    .filter(|&&(_, from)| before[from] != after[from])
                    .count() as u64
            })
            .sum()
    }

    pub(super) fn path(
        &self,
        map: &RoadMap,
        mut from: usize,
        goal: usize,
    ) -> Result<Vec<usize>, &'static str> {
        let n = map.nodes.len();
        if from == goal {
            return Ok(vec![from]);
        }
        let tree = match self {
            Self::Sparse(s) if s.component[from] != s.component[goal] => return Ok(Vec::new()),
            Self::Sparse(s) => Some(s.tree(map, goal)),
            _ => None,
        };
        let mut out = vec![from];
        while from != goal {
            from = match self {
                Self::Dense(rows) => rows[from * n + goal],
                Self::Sparse(_) => tree.as_ref().unwrap()[from] as usize,
            };
            if from == NONE {
                return Ok(Vec::new());
            }
            if out.len() >= n || from >= n {
                return Err("Invalid next-hop table");
            }
            out.push(from);
        }
        Ok(out)
    }
}

type Cache = VecDeque<(usize, Arc<[u16]>)>;

pub(super) struct Sparse {
    component: Vec<usize>,
    closed: Vec<bool>,
    trees: Mutex<Cache>,
}

impl Sparse {
    fn new(map: &RoadMap, closed: &[usize]) -> Self {
        let mut blocked = vec![false; map.lanes.len() / 2];
        for &edge in closed {
            blocked[edge] = true;
        }
        let mut component = vec![NONE; map.nodes.len()];
        let mut stack = Vec::new();
        for root in 0..component.len() {
            if component[root] != NONE {
                continue;
            }
            component[root] = root;
            stack.push(root);
            while let Some(i) = stack.pop() {
                for &id in &map.adjacency[i] {
                    let j = map.lanes[id].to;
                    if !blocked[id / 2] && component[j] == NONE {
                        component[j] = root;
                        stack.push(j);
                    }
                }
            }
        }
        Self {
            component,
            closed: blocked,
            trees: Mutex::new(VecDeque::new()),
        }
    }

    fn tree(&self, map: &RoadMap, goal: usize) -> Arc<[u16]> {
        // Shared across clones. One builder at a time avoids duplicate floods
        // when workers reach the same junction at once. Rows are immutable.
        let mut trees = self.trees.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((_, row)) = trees.iter().find(|(id, _)| *id == goal) {
            return row.clone();
        }
        if trees.len() == TREE_LIMIT {
            trees.pop_front();
        }
        let mut row = vec![u16::MAX; map.nodes.len()];
        row[goal] = goal as u16;
        if map.uniform {
            self.bfs(map, goal, &mut row);
        } else {
            self.dijkstra(map, goal, &mut row);
        }
        let row: Arc<[u16]> = row.into();
        trees.push_back((goal, row.clone()));
        row
    }

    fn bfs(&self, map: &RoadMap, goal: usize, row: &mut [u16]) {
        // Adjacency is sorted by node, independent of edge declaration order.
        let mut queue = VecDeque::from([goal]);
        while let Some(i) = queue.pop_front() {
            for &id in &map.adjacency[i] {
                let j = map.lanes[id].to;
                if !self.closed[id / 2] && row[j] == u16::MAX {
                    row[j] = i as u16;
                    queue.push_back(j);
                }
            }
        }
    }

    fn dijkstra(&self, map: &RoadMap, goal: usize, row: &mut [u16]) {
        // Positive finite distances sort in the same order as their bits.
        let mut distance = vec![f64::INFINITY; row.len()];
        distance[goal] = 0.;
        let mut heap = BinaryHeap::from([Reverse((0u64, goal))]);
        while let Some(Reverse((key, i))) = heap.pop() {
            if distance[i].to_bits() != key {
                continue;
            }
            for &id in &map.adjacency[i] {
                if self.closed[id / 2] {
                    continue;
                }
                let lane = map.lanes[id];
                let j = lane.to;
                let cost = distance[i] + lane.len;
                if cost < distance[j] {
                    distance[j] = cost;
                    row[j] = i as u16;
                    heap.push(Reverse((cost.to_bits(), j)));
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::network::{MAX_NODES, Network, Start};

    #[test]
    fn large_weighted_graph_routes_and_bounds_destination_cache() {
        let nodes: Vec<_> = (0..MAX_NODES)
            .map(|i| [i as f64 * 20., (i % 3) as f64])
            .collect();
        let mut edges: Vec<_> = (1..nodes.len()).map(|i| [i - 1, i]).collect();
        edges.push([0, 5]);
        let world = Network::new(&nodes, &edges, &[], 1., 4.).unwrap();
        assert!(world.next_lanes(None).is_err());
        assert_eq!(world.route(0, 6, None).unwrap(), [0, 5, 6]);
        assert_eq!(
            world.route(0, 6, Some(edges.len() - 1)).unwrap(),
            [0, 1, 2, 3, 4, 5, 6]
        );
        assert!(world.route(0, MAX_NODES - 1, Some(20)).unwrap().is_empty());
        for goal in 1..=TREE_LIMIT + 4 {
            assert_eq!(world.route(0, goal, None).unwrap().last(), Some(&goal));
        }
        let Routes::Sparse(plan) = world.next.as_ref() else {
            panic!()
        };
        assert_eq!(plan.trees.lock().unwrap().len(), TREE_LIMIT);
        assert!(world.map.ids.is_empty());
    }

    #[test]
    fn interleaved_destinations_above_cache_capacity_count_each_trip_once() {
        let n = 1024;
        let nodes: Vec<_> = (0..n)
            .map(|i| [(i % 512) as f64 * 20., (i / 512) as f64 * 20.])
            .collect();
        let mut edges: Vec<_> = (1..512)
            .flat_map(|i| [[i - 1, i], [i - 1 + 512, i + 512]])
            .collect();
        edges.extend([[0, 512], [511, 1023]]);
        let starts: Vec<_> = (0..2)
            .flat_map(|row| {
                (0..=TREE_LIMIT).map(move |i| Start {
                    from: i,
                    to: i + 1,
                    goal: 300 + i,
                    progress: 6. + row as f64 * 8.,
                    cruise: 6.,
                })
            })
            .collect();
        let mut world = Network::new(&nodes, &edges, &starts, 1., 4.).unwrap();
        let count = world.step_closed(&[400]).unwrap().rerouted;
        assert_eq!(count, starts.len() as u64);
        assert_eq!(world.step_closed(&[400]).unwrap().rerouted, count);
        // Both rows cut. A trip that becomes unreachable is not rerouted.
        let stats = world.step_closed(&[400, 401]).unwrap();
        assert_eq!(stats.rerouted, count);
        assert_eq!(stats.stranded, starts.len());
    }

    #[test]
    fn slow_motion_into_far_origin_view_remains_visible() {
        let mut world = Network::new(
            &[[999900., 0.], [1000000., 0.]],
            &[[0, 1]],
            &[Start {
                from: 0,
                to: 1,
                goal: 1,
                progress: 10. + 2f64.powi(-34),
                cruise: 6e-11,
            }],
            1.35,
            4.,
        )
        .unwrap();
        let view = [999910. + 2f64.powi(-33), -2., 999915., 2.];
        world.step_in(&[], view).unwrap();
        assert!(world.poses().next().unwrap().position[0] >= view[0]);
        assert_eq!(world.poses_in(view).count(), 1);
    }

    #[test]
    fn cruise_and_full_steps_match_through_queues_and_closures() {
        let start = |progress, cruise| Start {
            from: 0,
            to: 1,
            goal: 2,
            progress,
            cruise,
        };
        let build = || {
            Network::new(
                &[[0., 0.], [40., 0.], [40., 40.]],
                &[[0, 1], [1, 2]],
                &[start(12., 14.), start(24., 6.)],
                1.,
                4.,
            )
            .unwrap()
        };
        let (mut full, mut tier) = (build(), build());
        let mut count = 0;
        for tick in 0..1500 {
            let blocked: &[usize] = if (100..360).contains(&tick) {
                &[1]
            } else {
                &[]
            };
            let x = if tick < 530 { 30. } else { 0. };
            let view = [x, -2., x + 10., 20.];
            assert_eq!(
                full.step_closed(blocked).unwrap(),
                tier.step_in(blocked, view).unwrap()
            );
            assert!(full.poses().eq(tier.poses()));
            assert!(full.poses_in(view).eq(tier.poses_in(view)));
            count += tier.cruising();
        }
        assert!(count > 0);
        assert!(tier.stats().delivered > 0);
    }
}
