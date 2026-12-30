//! Named networks persist authoritative motion only. Queues, reservations
//! and route plans are derived, no runtime indices cross world lifetimes.
use super::{NONE, Network, Pose, Queues, RATE, Stats};
use crate::PersistentId;
use serde::{Deserialize, Serialize};
use std::{collections::HashMap, sync::Arc};

const VERSION: u8 = 1;
const MAX_SAFE: u64 = (1 << 53) - 1;

pub(super) struct Identities {
    keys: Vec<PersistentId>,
    slots: HashMap<PersistentId, usize>,
    starts: Vec<StartStamp>,
}

impl Identities {
    pub(super) fn precedes(&self, a: usize, b: usize) -> bool {
        self.keys[a] < self.keys[b]
    }
}

// Use the exact f64 bits throughout the opaque save. Rounded progress
// could move an agent across a junction or a delivery boundary on resume.
#[derive(Serialize, Deserialize, PartialEq, Clone, Copy)]
#[serde(deny_unknown_fields)]
struct StartStamp {
    lane: usize,
    away: usize,
    progress: u64,
    distance: u64,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Motion {
    key: String,
    start: StartStamp,
    lane: usize,
    previous: usize,
    progress: u64,
    speed: u64,
    age: u64,
    trips: u64,
}

#[derive(Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
struct Graph {
    nodes: Vec<[u64; 2]>,
    edges: Vec<[usize; 2]>,
    gap: u64,
    offset: u64,
}

impl Graph {
    fn of(world: &Network) -> Self {
        Self {
            nodes: world
                .map
                .nodes
                .iter()
                .map(|p| p.map(f64::to_bits))
                .collect(),
            edges: world
                .map
                .lanes
                .iter()
                .step_by(2)
                .map(|l| [l.from, l.to])
                .collect(),
            gap: world.gap.to_bits(),
            offset: world.offset.to_bits(),
        }
    }
}

// Keep the scalar encoding of open and single-edge worlds. A multi-edge
// checkpoint must already be sorted and unique, like the runtime key.
#[derive(Serialize, Deserialize)]
#[serde(untagged)]
enum Closures {
    One(Option<usize>),
    Many(Vec<usize>),
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Checkpoint {
    version: u8,
    graph: Graph,
    tick: u64,
    closed: Closures,
    rerouted: u64,
    agents: Vec<Motion>,
}

impl Network {
    /// Assign one application key per start before ticking. An optional save
    /// can be loaded with the starts and keys reordered together.
    pub fn identify<S: AsRef<str>>(
        &mut self,
        keys: &[S],
        saved: Option<&str>,
    ) -> Result<(), &'static str> {
        if self.stats.tick != 0
            || self.identities.is_some()
            || keys.is_empty()
            || keys.len() != self.agents.len()
        {
            return Err("Assign one ID per network agent before stepping");
        }
        let keys: Vec<_> = keys
            .iter()
            .map(|id| PersistentId::new(id.as_ref()))
            .collect::<Result<_, _>>()?;
        let slots: HashMap<_, _> = keys.iter().cloned().zip(0..).collect();
        if slots.len() != keys.len() {
            return Err("Duplicate network agent ID");
        }
        let starts = self
            .agents
            .iter()
            .map(|a| StartStamp {
                lane: a.lane,
                away: a.away,
                progress: a.p.to_bits(),
                distance: a.distance.to_bits(),
            })
            .collect();
        let ids = Identities {
            keys,
            slots,
            starts,
        };
        if let Some(saved) = saved {
            let data: Checkpoint =
                serde_json::from_str(saved).map_err(|_| "Invalid network checkpoint")?;
            self.restore_named(&ids, data)?;
        }
        self.identities = Some(Arc::new(ids));
        Ok(())
    }

    /// Translate a simulation slot (not a compacted draw index).
    pub fn key(&self, slot: usize) -> Option<&str> {
        Some(self.identities.as_ref()?.keys.get(slot)?.as_str())
    }

    /// Resolve just one committed pose, independent of any view.
    pub fn get(&self, key: &str) -> Option<Pose> {
        let slot = self.identities.as_ref()?.slots.get(key)?;
        Some(self.pose(*slot))
    }

    /// The payload does not depend on view order or agent declaration order.
    pub fn snapshot(&self) -> Result<String, &'static str> {
        let ids = self
            .identities
            .as_ref()
            .ok_or("Network snapshot requires agent IDs")?;
        let mut agents: Vec<_> = self
            .agents
            .iter()
            .enumerate()
            .map(|(i, a)| Motion {
                key: ids.keys[i].as_str().into(),
                start: ids.starts[i],
                lane: a.lane,
                previous: a.previous,
                progress: a.p.to_bits(),
                speed: a.speed.to_bits(),
                age: a.age,
                trips: a.trips,
            })
            .collect();
        agents.sort_unstable_by(|a, b| a.key.cmp(&b.key));
        serde_json::to_string(&Checkpoint {
            version: VERSION,
            graph: Graph::of(self),
            tick: self.stats.tick,
            closed: match self.closed.as_slice() {
                [] => Closures::One(None),
                [id] => Closures::One(Some(*id)),
                _ => Closures::Many(self.closed.clone()),
            },
            rerouted: self.stats.rerouted,
            agents,
        })
        .map_err(|_| "Unable to save network checkpoint")
    }

    fn restore_named(&mut self, ids: &Identities, saved: Checkpoint) -> Result<(), &'static str> {
        let closed = match saved.closed {
            Closures::One(edge) => edge.into_iter().collect(),
            Closures::Many(edges) if edges.len() > 1 && edges.windows(2).all(|w| w[0] < w[1]) => {
                edges
            }
            _ => return Err("Invalid saved network closures"),
        };
        if saved.version != VERSION
            || saved.graph != Graph::of(self)
            || saved.agents.len() != self.agents.len()
            || saved.agents.windows(2).any(|p| p[0].key >= p[1].key)
            || saved.tick > MAX_SAFE
            || saved.rerouted > MAX_SAFE
            || saved.rerouted > saved.tick.saturating_mul(self.agents.len() as u64)
            || (saved.tick == 0 && !closed.is_empty())
        {
            return Err("Incompatible network checkpoint");
        }
        self.map.check(closed.last().copied())?;
        let mut agents = self.agents.clone();
        let mut busy = vec![false; self.map.nodes.len()];
        let mut stats = Stats {
            tick: saved.tick,
            rerouted: saved.rerouted,
            ..Stats::default()
        };
        let mut moving = 0;
        for state in saved.agents {
            let &slot = ids
                .slots
                .get(state.key.as_str())
                .ok_or("Unknown network agent ID")?;
            let a = &mut agents[slot];
            let lane = self.map.lanes.get(state.lane).ok_or("Invalid saved lane")?;
            let previous = self
                .map
                .lanes
                .get(state.previous)
                .ok_or("Invalid saved previous lane")?;
            let p = f64::from_bits(state.progress);
            let speed = f64::from_bits(state.speed);
            if state.start != ids.starts[slot]
                || state.age > saved.tick
                || state.trips > saved.tick
                || !(-self.gap - 1e-9..=lane.len - self.gap + 1e-9).contains(&p)
                || !(0.0..=a.distance * RATE + 1e-9).contains(&speed)
                || (state.previous == state.lane
                    && (state.lane != a.lane || p < self.gap || state.trips != 0))
                || (state.previous != state.lane && previous.to != lane.from)
                || (saved.tick == 0
                    && (a.lane != state.lane
                        || a.previous != state.previous
                        || p != a.p
                        || speed != a.speed))
            {
                return Err("Invalid saved agent state");
            }
            if p < self.gap && std::mem::replace(&mut busy[lane.from], true) {
                return Err("Conflicting saved reservations");
            }
            a.lane = state.lane;
            a.previous = state.previous;
            a.p = p;
            a.speed = speed;
            a.age = state.age;
            a.trips = state.trips;
            a.goal = if a.trips.is_multiple_of(2) {
                a.away
            } else {
                a.home
            };
            stats.delivered = stats
                .delivered
                .checked_add(a.trips)
                .filter(|n| *n <= MAX_SAFE)
                .ok_or("Invalid saved trip total")?;
            stats.waiting += usize::from(a.age > 0);
            stats.occupants += usize::from(closed.binary_search(&(a.lane / 2)).is_ok());
            moving += usize::from(saved.tick > 0 && a.speed > 1e-7);
        }
        let queues = Queues::new(&agents, self.map.lanes.len(), self.gap)?;
        // No changes to the live world before all fallible validation passes.
        if !closed.is_empty() {
            let detour = self.map.routes(&closed).into();
            self.cached = Some((Vec::new(), std::mem::replace(&mut self.next, detour)));
        }
        self.connected = !self.next[..self.map.nodes.len()].contains(&NONE);
        stats.stranded = agents
            .iter()
            .filter(|a| self.next[a.key(&self.map)] == NONE)
            .count();
        self.closed = closed;
        self.queues = queues;
        self.agents = agents;
        self.busy = busy;
        self.stats = stats;
        self.moving = moving;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::network::Start;

    fn junction(reverse: bool) -> Network {
        let start = |from, to, goal| Start {
            from,
            to,
            goal,
            progress: 10.,
            cruise: 12.,
        };
        let mut starts = [start(0, 1, 2), start(3, 1, 4)];
        if reverse {
            starts.reverse()
        }
        Network::new(
            &[[-20., 0.], [0., 0.], [0., 20.], [0., -20.], [20., 0.]],
            &[[0, 1], [1, 2], [3, 1], [1, 4]],
            &starts,
            1.35,
            4.,
        )
        .unwrap()
    }

    #[test]
    fn restored_movement_preserves_ties_waits_turns_closures_and_repeated_trips() {
        let keys = ["乙", "甲"];
        let mut initial = junction(false);
        initial.identify(&keys, None).unwrap();
        let mut swapped = junction(true);
        swapped.identify(&["甲", "乙"], None).unwrap();
        assert_eq!(initial.get("甲").unwrap().id, 1);
        assert_eq!(swapped.get("甲").unwrap().id, 0);
        assert_eq!(initial.get("unknown"), None);
        assert_eq!(initial.key(42), None);
        let mut resumed = swapped.clone();
        for tick in 0..1100 {
            let closure = (130..460).contains(&tick).then_some(1);
            let stats = initial.step(closure).unwrap();
            assert_eq!(swapped.step(closure), Ok(stats));
            assert_eq!(resumed.step(closure), Ok(stats));
            assert_eq!(initial.snapshot(), swapped.snapshot());
            assert_eq!(resumed.snapshot(), swapped.snapshot());
            if tick == 31 {
                assert_eq!(initial.get("乙").unwrap().from, 1);
            }
            if [31, 131, 147, 300, 459, 460, 530, 999].contains(&tick) {
                let save = initial.snapshot().unwrap();
                resumed = junction(true);
                resumed.identify(&["甲", "乙"], Some(&save)).unwrap();
                assert_eq!(resumed.snapshot().unwrap(), save);
                assert_eq!(resumed.stats(), stats);
                assert_eq!(resumed.moving(), initial.moving());
                assert_eq!(
                    resumed.poses().collect::<Vec<_>>(),
                    swapped.poses().collect::<Vec<_>>()
                );
            }
        }
        assert!(resumed.stats().delivered > 2);
    }

    #[test]
    fn bad_identity_and_corrupt_records_cannot_replace_live_state() {
        let mut source = junction(false);
        let keys = ["a", "b"];
        assert!(source.snapshot().is_err());
        for ids in [&["same", "same"][..], &["a"], &["", "b"]] {
            assert!(source.identify(ids, None).is_err());
        }
        source.identify(&keys, None).unwrap();
        assert!(source.identify(&keys, None).is_err());
        source.step(Some(2)).unwrap();
        let state = source.snapshot().unwrap();
        let mut flow = junction(false);
        let initial = flow.poses().collect::<Vec<_>>();
        assert!(flow.identify(&["b", "a"], Some(&state)).is_err());
        assert!(flow.identify(&["a", "c"], Some(&state)).is_err());
        for (field, value) in [
            ("/version", 2),
            ("/closed", 4),
            ("/agents/0/lane", 300),
            ("/agents/0/age", 4),
            ("/graph/gap", 0),
        ] {
            let mut corrupt: serde_json::Value = serde_json::from_str(&state).unwrap();
            *corrupt.pointer_mut(field).unwrap() = value.into();
            assert!(flow.identify(&keys, Some(&corrupt.to_string())).is_err());
            assert_eq!(flow.stats().tick, 0);
            assert_eq!(flow.key(0), None);
            assert_eq!(flow.poses().collect::<Vec<_>>(), initial);
        }
        flow.identify(&keys, Some(&state)).unwrap();
        assert_eq!(flow.stats(), source.stats());
    }
}
