//! Native and Web bindings share this network packet format and validation.
use tide3d::world::network::{MAX_EDGES, MAX_NODES, Network, Pose, Start, Stats};
mod regions;
pub use regions::RegionBatch;
#[cfg(target_arch = "wasm32")]
use wasm_bindgen::prelude::*;

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub struct NetworkBatch {
    pub(crate) world: Network,
    // Host input staging. Replacing this packet never changes the simulated
    // state until the next advance, and observing the world never applies it.
    closures: Vec<usize>,
    edge_count: usize,
    // Reuse the ID list while streaming the matrix block into the return packet.
    ids: Vec<f32>,
    // A bound view is projected once per observation, shared by all draws.
    rows: Vec<[f32; 4]>,
}

fn index(value: f64) -> Result<usize, &'static str> {
    if (0.0..=u32::MAX as f64).contains(&value) && value.fract() == 0. {
        Ok(value as usize)
    } else {
        Err("Expected an integer network index")
    }
}

fn closure(value: f64) -> Result<Option<usize>, &'static str> {
    if value == -1. {
        Ok(None)
    } else {
        index(value).map(Some)
    }
}

// -1 opens all edges, -2 selects the last staged set. Keep the scalar
// single-edge path allocation-free for all hosts and population sizes.
fn selected<'a>(
    value: f64,
    staged: &'a [usize],
    single: &'a mut usize,
) -> Result<&'a [usize], &'static str> {
    if value == -2. && !staged.is_empty() {
        return Ok(staged);
    }
    if let Some(edge) = closure(value)? {
        *single = edge;
        return Ok(std::slice::from_ref(single));
    }
    Ok(&[])
}

fn bounds([x0, z0, x1, z1]: [f64; 4]) -> Result<(), &'static str> {
    if x0 <= x1 && z0 <= z1 {
        Ok(())
    } else {
        Err("Invalid network window")
    }
}

struct Layout<'a> {
    nodes: &'a [[f64; 2]],
    edges: Vec<[usize; 2]>,
    starts: Vec<Start>,
    offset: f64,
    gap: f64,
}
impl<'a> Layout<'a> {
    fn parse(
        config: &[f64],
        nodes: &'a [f64],
        edges: &[f64],
        starts: &[f64],
    ) -> Result<Self, &'static str> {
        let &[offset, gap] = config else {
            return Err("Expected offset and gap");
        };
        let (nodes, nt) = nodes.as_chunks::<2>();
        let (edges, et) = edges.as_chunks::<2>();
        let (starts, at) = starts.as_chunks::<5>();
        if !nt.is_empty()
            || !et.is_empty()
            || !at.is_empty()
            || nodes.len() > MAX_NODES
            || edges.len() > MAX_EDGES
            || starts.len() > 100_000
        {
            return Err("Invalid network packet lengths");
        }
        let edges = edges
            .iter()
            .map(|&[i, j]| Ok([index(i)?, index(j)?]))
            .collect::<Result<Vec<_>, &str>>()?;
        let starts = starts
            .iter()
            .map(|&[a, b, progress, cruise, goal]| {
                Ok(Start {
                    from: index(a)?,
                    to: index(b)?,
                    progress,
                    cruise,
                    goal: index(goal)?,
                })
            })
            .collect::<Result<Vec<_>, &str>>()?;
        Ok(Self {
            nodes,
            edges,
            starts,
            offset,
            gap,
        })
    }
}
fn summary(s: Stats) -> [f64; 7] {
    [
        s.tick as f64,
        s.delivered as f64,
        s.waiting as f64,
        s.stranded as f64,
        s.rerouted as f64,
        s.occupants as f64,
        s.violations as f64,
    ]
}
fn planar(a: Pose) -> [f32; 4] {
    let [x, z] = a.position;
    let [dx, dz] = a.forward;
    [x as f32, z as f32, dx as f32, dz as f32]
}
fn model(a: Pose) -> [f32; 16] {
    transform(planar(a))
}
fn transform([x, z, dx, dz]: [f32; 4]) -> [f32; 16] {
    [
        -dz, 0., dx, 0., 0., 1., 0., 0., -dx, 0., -dz, 0., x, 0., z, 1.,
    ]
}
fn detail(a: Pose) -> [f64; 11] {
    [
        a.id as f64,
        a.position[0],
        a.position[1],
        a.forward[0],
        a.forward[1],
        a.speed,
        a.from as f64,
        a.to as f64,
        a.goal as f64,
        a.progress,
        a.trips as f64,
    ]
}
impl NetworkBatch {
    pub fn new(
        config: &[f64],
        nodes: &[f64],
        edges: &[f64],
        starts: &[f64],
    ) -> Result<Self, &'static str> {
        let Layout {
            nodes,
            edges,
            starts,
            offset,
            gap,
        } = Layout::parse(config, nodes, edges, starts)?;
        Ok(Self {
            world: Network::new(nodes, &edges, &starts, offset, gap)?,
            closures: Vec::new(),
            edge_count: edges.len(),
            ids: Vec::new(),
            rows: Vec::new(),
        })
    }
    pub fn identify(&mut self, keys: &[String], saved: &str) -> Result<(), &'static str> {
        self.world
            .identify(keys, (!saved.is_empty()).then_some(saved))
    }
    pub fn lookup(&self, key: &str) -> Vec<f64> {
        self.world
            .get(key)
            .map(|p| detail(p).to_vec())
            .unwrap_or_default()
    }
    pub fn snapshot(&self) -> Result<String, &'static str> {
        self.world.snapshot()
    }
    pub fn stage_closures(&mut self, edges: &[u32]) -> Result<(), &'static str> {
        if edges.len() < 2
            || edges.len() > self.edge_count
            || edges.iter().any(|&e| e as usize >= self.edge_count)
            || edges.windows(2).any(|w| w[0] >= w[1])
        {
            return Err("Expected sorted, unique closed edges");
        }
        self.closures.clear();
        self.closures.extend(edges.iter().map(|&e| e as usize));
        Ok(())
    }
    pub fn prepare_route(&mut self, closed: f64) -> Result<(), &'static str> {
        self.world
            .prepare_closures(selected(closed, &self.closures, &mut 0)?)
    }
    pub fn next_lanes(&self, closed: f64) -> Result<Vec<u32>, &'static str> {
        self.world
            .next_lanes_avoiding(selected(closed, &self.closures, &mut 0)?)
    }
    pub fn path(&self, from: f64, to: f64, closed: f64) -> Result<Vec<f64>, &'static str> {
        Ok(self
            .world
            .route_avoiding(
                index(from)?,
                index(to)?,
                selected(closed, &self.closures, &mut 0)?,
            )?
            .into_iter()
            .map(|id| id as f64)
            .collect())
    }
    pub fn advance(&mut self, closed: f64, view: [f64; 4]) -> Result<Vec<f64>, &'static str> {
        self.advance_many(1., closed, view)
    }
    /// Catch up a fixed step clock without materializing intermediate positions.
    pub fn advance_many(
        &mut self,
        count: f64,
        closed: f64,
        view: [f64; 4],
    ) -> Result<Vec<f64>, &'static str> {
        self.run(count, closed, view)?;
        self.read(view)
    }
    fn run(&mut self, count: f64, closed: f64, view: [f64; 4]) -> Result<(), &'static str> {
        let count = index(count)?;
        if !(1..=120).contains(&count) {
            return Err("Expected 1 to 120 steps");
        }
        bounds(view)?;
        let mut single = 0;
        let edges = selected(closed, &self.closures, &mut single)?;
        let unbounded = view
            == [
                f64::NEG_INFINITY,
                f64::NEG_INFINITY,
                f64::INFINITY,
                f64::INFINITY,
            ];
        for _ in 0..count {
            if unbounded {
                self.world.step_closed(edges)?;
            } else {
                self.world.step_in(edges, view)?;
            }
        }
        self.rows.clear();
        Ok(())
    }
    pub fn cruising(&self) -> usize {
        self.world.cruising()
    }

    fn counters(&self) -> [f64; 7] {
        summary(self.world.stats())
    }

    /// Retain the last draw in Rust. Decision bounds and presentation bounds
    /// are independent, and both must be valid before changing the world.
    pub fn update_bound(
        &mut self,
        count: f64,
        closed: f64,
        windows: &[f64],
    ) -> Result<Vec<f64>, &'static str> {
        let (&[interest, draw], []) = windows.as_chunks::<4>() else {
            return Err("Expected two network windows");
        };
        bounds(interest)?;
        bounds(draw)?;
        if count != 0. {
            self.run(count, closed, interest)?;
        }
        self.rows.clear();
        self.ids.clear();
        for pose in self.world.poses_in(draw) {
            self.rows.push(planar(pose));
            self.ids.push(pose.id as f32);
        }
        let mut packet = Vec::with_capacity(9);
        packet.extend(self.counters());
        packet.extend([self.rows.len() as f64, self.world.moving() as f64]);
        Ok(packet)
    }

    pub fn visible_id(&self, slot: u32) -> Result<u32, &'static str> {
        if slot as usize >= self.rows.len() {
            return Err("Invalid visible slot");
        }
        Ok(self.ids[slot as usize] as u32)
    }

    pub fn matrices(&self) -> Vec<f32> {
        self.rows.iter().copied().flat_map(transform).collect()
    }

    /// Render packet with 7 f64 counters, a contiguous block of column-major
    /// f32 matrices, then one f32 ID per matrix. IDs are bounded by 100,000.
    /// Count 0 observes the existing state without changing the closure.
    pub fn packed(
        &mut self,
        count: f64,
        closed: f64,
        view: [f64; 4],
    ) -> Result<Vec<u8>, &'static str> {
        if count == 0. {
            bounds(view)?;
        } else {
            self.run(count, closed, view)?;
        }
        self.rows.clear();
        let poses = self.world.poses_in(view);
        // Reserve the previous visible population, not the entire world.
        let mut bytes = Vec::with_capacity(56 + 68 * self.ids.len());
        bytes.extend_from_slice(bytemuck::bytes_of(&self.counters()));
        self.ids.clear();
        for a in poses {
            bytes.extend_from_slice(bytemuck::bytes_of(&model(a)));
            self.ids.push(a.id as f32);
        }
        bytes.extend_from_slice(bytemuck::cast_slice(&self.ids));
        Ok(bytes)
    }

    /// Global stats followed by 11 values per visible agent in ID order.
    pub fn read(&self, view: [f64; 4]) -> Result<Vec<f64>, &'static str> {
        bounds(view)?;
        let poses = self.world.poses_in(view);
        let mut out = Vec::with_capacity(7 + 11 * self.ids.len());
        out.extend(self.counters());
        for a in poses {
            out.extend(detail(a));
        }
        Ok(out)
    }
}

impl crate::InstanceSource for NetworkBatch {
    fn visible_count(&self) -> usize {
        self.rows.len()
    }
    fn write_planar(&self, output: &mut Vec<[f32; 4]>) -> bool {
        output.clear();
        output.extend_from_slice(&self.rows);
        true
    }
    fn write_dense(
        &self,
        output: &mut Vec<tide3d::Instance>,
        color: [u8; 4],
        root: Option<tide3d::Mat4>,
    ) -> Result<(), String> {
        output.clear();
        output.extend(self.rows.iter().map(|&row| {
            let local = transform(row);
            let matrix = root.map_or(local, |m| {
                (m * tide3d::Mat4::from_cols_array(&local)).to_cols_array()
            });
            tide3d::Instance { matrix, color }
        }));
        Ok(())
    }
}

#[cfg(target_arch = "wasm32")]
#[wasm_bindgen]
impl NetworkBatch {
    #[wasm_bindgen(js_name = advanceBound)]
    pub fn step_bound(
        &mut self,
        count: f64,
        closed: f64,
        windows: &[f64],
    ) -> Result<Vec<f64>, JsValue> {
        self.update_bound(count, closed, windows)
            .map_err(tide3d::platform::browser::error)
    }
    #[wasm_bindgen(js_name = visibleId)]
    pub fn id_at(&self, slot: u32) -> Result<u32, JsValue> {
        self.visible_id(slot)
            .map_err(tide3d::platform::browser::error)
    }
    pub fn transforms(&self) -> Vec<f32> {
        self.matrices()
    }
    #[wasm_bindgen(js_name = identify)]
    pub fn assign_keys(&mut self, keys: Vec<String>, saved: &str) -> Result<(), JsValue> {
        self.identify(&keys, saved)
            .map_err(tide3d::platform::browser::error)
    }
    #[wasm_bindgen(js_name = lookup)]
    pub fn by_key(&self, key: &str) -> Vec<f64> {
        self.lookup(key)
    }
    #[wasm_bindgen(js_name = snapshot)]
    pub fn checkpoint(&self) -> Result<String, JsValue> {
        self.snapshot().map_err(tide3d::platform::browser::error)
    }
    #[wasm_bindgen(js_name = cruising)]
    pub fn cruising_count(&self) -> usize {
        self.cruising()
    }
    #[wasm_bindgen(js_name = stageClosures)]
    pub fn stage(&mut self, edges: &[u32]) -> Result<(), JsValue> {
        self.stage_closures(edges)
            .map_err(tide3d::platform::browser::error)
    }
    #[wasm_bindgen(js_name = prepareRoute)]
    pub fn prepare(&mut self, closed: f64) -> Result<(), JsValue> {
        self.prepare_route(closed)
            .map_err(tide3d::platform::browser::error)
    }
    #[wasm_bindgen(js_name = nextLanes)]
    pub fn lanes(&self, closed: f64) -> Result<Vec<u32>, JsValue> {
        self.next_lanes(closed)
            .map_err(tide3d::platform::browser::error)
    }
    pub fn route(&self, from: f64, to: f64, closed: f64) -> Result<Vec<f64>, JsValue> {
        self.path(from, to, closed)
            .map_err(tide3d::platform::browser::error)
    }
    pub fn step(
        &mut self,
        closed: f64,
        x0: f64,
        z0: f64,
        x1: f64,
        z1: f64,
    ) -> Result<Vec<f64>, JsValue> {
        self.advance(closed, [x0, z0, x1, z1])
            .map_err(tide3d::platform::browser::error)
    }
    #[wasm_bindgen(js_name = advance)]
    pub fn step_many(
        &mut self,
        count: f64,
        closed: f64,
        x0: f64,
        z0: f64,
        x1: f64,
        z1: f64,
    ) -> Result<Vec<f64>, JsValue> {
        self.advance_many(count, closed, [x0, z0, x1, z1])
            .map_err(tide3d::platform::browser::error)
    }
    #[wasm_bindgen(js_name = advancePacked)]
    pub fn step_packed(
        &mut self,
        count: f64,
        closed: f64,
        x0: f64,
        z0: f64,
        x1: f64,
        z1: f64,
    ) -> Result<Vec<u8>, JsValue> {
        self.packed(count, closed, [x0, z0, x1, z1])
            .map_err(tide3d::platform::browser::error)
    }
    pub fn observe(&self, x0: f64, z0: f64, x1: f64, z1: f64) -> Result<Vec<f64>, JsValue> {
        self.read([x0, z0, x1, z1])
            .map_err(tide3d::platform::browser::error)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::InstanceSource;

    #[test]
    fn bound_network_draws_share_the_committed_selection_across_views_and_uploads() {
        let make = || {
            NetworkBatch::new(
                &[1., 4.],
                &[0., 0., 40., 0., 40., 40.],
                &[0., 1., 1., 2.],
                &[0., 1., 20., 12., 2., 2., 1., 12., 8., 0.],
            )
            .unwrap()
        };
        let (mut source, mut explicit) = (make(), make());
        let all = [-100., -100., 100., 100.];
        let away = [100.; 4];
        let east = [30., 5., 42., 40.];
        let mut planar = Vec::new();
        let mut dense = Vec::new();
        for (steps, draw) in [(1., all), (0., east), (0., away), (99., all)] {
            let summary = source
                .update_bound(steps, -1., &[away, draw].concat())
                .unwrap();
            let expected = explicit.packed(steps, -1., draw).unwrap();
            let n = (expected.len() - 56) / 68;
            assert_eq!(
                &expected[..56],
                bytemuck::cast_slice::<f64, u8>(&summary[..7])
            );
            assert_eq!(summary[7], n as f64);
            assert_eq!(source.visible_count(), n);
            assert_eq!(source.read(all), explicit.read(all));
            if steps == 1. {
                assert_eq!(source.cruising(), 2);
                assert_eq!(n, 2);
            }
            if draw == east {
                assert_eq!(n, 1);
                assert_eq!(source.visible_id(0), Ok(1));
            }
            assert!(source.visible_id(n as u32).is_err());
            assert!(source.write_planar(&mut planar));
            let matrices = source.matrices();
            assert_eq!(
                bytemuck::cast_slice::<f32, u8>(&matrices),
                &expected[56..56 + 64 * n]
            );
            assert_eq!(
                planar
                    .iter()
                    .copied()
                    .flat_map(transform)
                    .collect::<Vec<_>>(),
                matrices
            );
            let mut parent = tide3d::Mat4::IDENTITY;
            parent.w_axis.y = 2.;
            source
                .write_dense(&mut dense, [255; 4], Some(parent))
                .unwrap();
            assert!(dense.iter().all(|i| i.matrix[13] == 2.));
            source.write_dense(&mut dense, [0; 4], None).unwrap();
            assert_eq!(
                dense.iter().flat_map(|i| i.matrix).collect::<Vec<_>>(),
                matrices
            );
            let before = source.read(all).unwrap();
            for bad in [&[0.; 7][..], &[0.; 9], &[0., 0., 1., 1., 2., 0., 0., 1.]] {
                assert!(source.update_bound(1., -1., bad).is_err());
            }
            assert_eq!(source.read(all).unwrap(), before);
            assert_eq!(source.matrices(), matrices);
        }
    }

    #[test]
    fn staged_edges_are_atomic_and_observing_does_not_apply_them() {
        let mut batch = NetworkBatch::new(
            &[1., 4.],
            &[0., 0., 20., 0., 40., 0., 60., 0.],
            &[0., 1., 1., 2., 2., 3.],
            &[0., 1., 8., 12., 3.],
        )
        .unwrap();
        let view = [-1., -2., 61., 2.];
        assert!(batch.packed(1., -2., view).is_err());
        batch.stage_closures(&[1, 2]).unwrap();
        assert!(batch.stage_closures(&[0, 3]).is_err());
        assert!(batch.stage_closures(&[2, 1]).is_err());
        assert_eq!(batch.path(0., 1., -2.).unwrap(), [0., 1.]);
        assert!(batch.path(0., 3., -2.).unwrap().is_empty());
        batch.packed(0., -2., view).unwrap();
        assert_eq!(batch.world.stats().stranded, 0);
        batch.packed(60., -2., view).unwrap();
        assert_eq!(batch.world.stats().stranded, 1);
        batch.packed(1., -1., view).unwrap();
        assert_eq!(batch.world.stats().stranded, 0);
    }

    #[test]
    fn packed_view_preserves_counters_ids_and_model_axes() {
        let mut batch = NetworkBatch::new(
            &[1., 4.],
            &[0., 0., 20., 0.],
            &[0., 1.],
            &[0., 1., 5., 6., 1., 1., 0., 7., 6., 0.],
        )
        .unwrap();
        let view = [-20., -2., 20., 0.];
        assert!(batch.packed(121., -1., view).is_err());
        assert!(batch.packed(3., -1., [f64::NAN; 4]).is_err());
        let bytes = batch.packed(0., -1., view).unwrap();
        assert_eq!(bytes.len(), 56 + 68);
        assert_eq!(&bytes[..56], bytemuck::cast_slice::<f64, u8>(&[0.; 7]));
        let values: Vec<f32> = bytes[56..]
            .as_chunks::<4>()
            .0
            .iter()
            .copied()
            .map(f32::from_ne_bytes)
            .collect();
        assert_eq!(
            values,
            [
                0., 0., -1., 0., 0., 1., 0., 0., 1., 0., 0., 0., 13., 0., -1., 1., 1.
            ]
        );
        let empty = batch.packed(6., -1., [100.; 4]).unwrap();
        assert_eq!(empty.len(), 56);
        assert_eq!(f64::from_ne_bytes(empty[..8].try_into().unwrap()), 6.);
        assert_eq!(
            batch.packed(0., -1., [-50., -50., 50., 50.]).unwrap().len(),
            56 + 2 * 68
        );
    }

    #[test]
    fn packet_validation_precedes_simulation_and_window_does_not_advance() {
        let nodes = [0., 0., 20., 0.];
        let config = [1., 4.];
        let edges = [0., 1.];
        let agents = [0., 1., 5., 6., 1., 1., 0., 7., 6., 0.];
        assert!(NetworkBatch::new(&config, &nodes, &[0., 0.1], &agents).is_err());
        assert!(NetworkBatch::new(&config, &nodes, &edges, &agents[..9]).is_err());
        let mut batch = NetworkBatch::new(&config, &nodes, &edges, &agents).unwrap();
        let all = [-100., -100., 100., 100.];
        assert!(batch.advance(-1., [f64::NAN; 4]).is_err());
        assert!(batch.advance(1., all).is_err());
        assert!(batch.advance(-1.5, all).is_err());
        let first = batch.read(all).unwrap();
        assert_eq!(first.len(), 7 + 2 * 11);
        assert_eq!(first[0], 0.);
        let at = batch.read([5., 1., 5., 1.]).unwrap();
        assert_eq!(at[7..], first[7..18]);
        let empty = batch.advance(-1., [100.; 4]).unwrap();
        assert_eq!(empty.len(), 7);
        assert_eq!(empty[0], 1.);
        let next = batch.read(all).unwrap();
        assert_eq!(&next[..7], empty);
        assert!(next[8] > first[8]);
        assert!(next[19] < first[19]);
    }
}

#[test]
fn batch_is_equivalent_to_individual_fixed_steps() {
    let make = || {
        NetworkBatch::new(
            &[1., 4.],
            &[0., 0., 20., 0.],
            &[0., 1.],
            &[0., 1., 5., 6., 1.],
        )
        .unwrap()
    };
    let (mut one, mut many) = (make(), make());
    let area = [-20., -20., 20., 20.];
    for n in [0., 121., -1., 2.5, f64::NAN] {
        assert!(many.advance_many(n, -1., area).is_err());
    }
    for _ in 0..120 {
        one.advance(-1., area).unwrap();
    }
    assert_eq!(
        many.advance_many(120., -1., area).unwrap(),
        one.read(area).unwrap()
    );
}
