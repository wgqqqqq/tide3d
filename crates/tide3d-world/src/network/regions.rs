//! Independent copies of a road network share their immutable topology.
//! Stable IDs and a barrier between updates and observations ensure that
//! scheduling cannot change the visible order or simulation results.
use super::{Network, Pose, Start, Stats};

#[cfg(not(target_family = "wasm"))]
use rayon::prelude::*;

#[cfg(not(target_family = "wasm"))]
pub(crate) mod schedule;

type Bounds = [f64; 4];

struct Region {
    world: Network,
    origin: [f64; 2],
    area: Bounds,
    base: usize,
}

impl Region {
    fn translate(&self, mut p: Pose) -> Pose {
        p.id += self.base;
        p.position[0] += self.origin[0];
        p.position[1] += self.origin[1];
        p
    }
    fn intersects(&self, [x0, z0, x1, z1]: Bounds) -> bool {
        let [left, near, right, far] = self.area;
        left <= x1 && near <= z1 && right >= x0 && far >= z0
    }
}

fn bounds(points: &[[f64; 2]], pad: f64) -> Bounds {
    let mut b = [
        f64::INFINITY,
        f64::INFINITY,
        f64::NEG_INFINITY,
        f64::NEG_INFINITY,
    ];
    for &[x, z] in points {
        b[0] = b[0].min(x - pad);
        b[1] = b[1].min(z - pad);
        b[2] = b[2].max(x + pad);
        b[3] = b[3].max(z + pad);
    }
    b
}

/// Multiple independently routed regions with the same layout and fleet.
/// Agents never cross between regions. Each network has its own reservations,
/// queues and agent state. One selected region can have a temporary closure.
/// At most 100,000 agents and 8 million lane + junction slots in total.
pub struct NetworkRegions {
    regions: Vec<Region>,
    area: Bounds,
    stats: Stats,
    moving: usize,
    parallel: bool,
    #[cfg(not(target_family = "wasm"))]
    schedule: schedule::Schedule,
}

impl NetworkRegions {
    pub fn new(
        nodes: &[[f64; 2]],
        edges: &[[usize; 2]],
        starts: &[Start],
        offset: f64,
        gap: f64,
        origins: &[[f64; 2]],
    ) -> Result<Self, &'static str> {
        Self::with_speeds(nodes, edges, starts, offset, gap, origins, &[])
    }

    /// Supply one positive multiplier for each region, or an empty list
    /// for unchanged cruise speeds. IDs use region index then spawn order.
    pub fn with_speeds(
        nodes: &[[f64; 2]],
        edges: &[[usize; 2]],
        starts: &[Start],
        offset: f64,
        gap: f64,
        origins: &[[f64; 2]],
        speed_scales: &[f64],
    ) -> Result<Self, &'static str> {
        let n = origins.len();
        if !(1..=100_000).contains(&n)
            || starts.len() > 100_000 / n
            || (!speed_scales.is_empty() && speed_scales.len() != n)
            || !origins.iter().flatten().all(|x| x.abs() <= 1e6)
        {
            return Err("Invalid network region population, origins or speeds");
        }
        let base = Network::new(nodes, edges, starts, offset, gap)?;
        // Limit the mutable queue and junction tables independently of
        // population. A tiny fleet could otherwise replicate a dense graph.
        if base.map.lanes.len() + nodes.len() > 8_000_000 / n {
            return Err("Network region queue budget exceeded");
        }
        let mut all = bounds(origins, 0.);
        // Turns are cubic Beziers in the convex hull of their controls.
        // Gap plus lateral offset covers all controls, also for U-turns.
        let local = bounds(nodes, gap + offset);
        for (v, d) in all.iter_mut().zip(local) {
            *v += d;
        }
        let mut regions = Vec::with_capacity(n);
        for (i, &[x, z]) in origins.iter().enumerate() {
            let factor = speed_scales.get(i).copied().unwrap_or(1.);
            if !factor.is_finite() || factor <= 0. {
                return Err("Invalid network region speed scale");
            }
            let mut world = base.clone();
            for a in &mut world.agents {
                a.speed *= factor;
                a.distance = a.speed / super::RATE;
                if !(a.speed > 0. && a.speed <= gap * super::RATE) {
                    return Err("Invalid scaled network speed");
                }
            }
            regions.push(Region {
                world,
                origin: [x, z],
                area: [x + local[0], z + local[1], x + local[2], z + local[3]],
                base: i * starts.len(),
            });
        }
        let mut world = Self {
            regions,
            area: all,
            stats: Stats::default(),
            moving: 0,
            parallel: true,
            #[cfg(not(target_family = "wasm"))]
            schedule: schedule::Schedule::default(),
        };
        world.reduce();
        Ok(world)
    }

    pub fn len(&self) -> usize {
        self.regions.len() * self.regions[0].world.agents.len()
    }
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
    pub fn stats(&self) -> Stats {
        self.stats
    }
    /// Entities with longitudinal speed above 1e-7 m/s on the last step.
    pub fn moving(&self) -> usize {
        self.moving
    }

    /// Opt out for reproducibility tests or a host that schedules externally.
    pub fn set_parallel(&mut self, enabled: bool) {
        self.parallel = enabled;
    }

    /// Upper bound for the last advance, or a single-step estimate before it.
    /// Worker counts describe scheduling, not simultaneous CPU utilization.
    pub fn worker_count(&self) -> usize {
        #[cfg(not(target_family = "wasm"))]
        if self.parallel {
            return self.schedule.last_step(self.regions.len(), self.len());
        }
        1
    }
    /// Upper bound for the most recent export. Clipped windows are serial.
    pub fn export_worker_count(&self) -> usize {
        #[cfg(not(target_family = "wasm"))]
        if self.parallel {
            return self.schedule.last_export();
        }
        1
    }
    /// Configured limit, prior to per-job adaptation and pool availability.
    pub fn worker_limit(&self) -> usize {
        #[cfg(not(target_family = "wasm"))]
        if self.parallel {
            return self.schedule.limit(self.regions.len());
        }
        1
    }

    /// Compatibility shorthand for a closure in the first region.
    pub fn step(&mut self, closed: Option<usize>) -> Result<Stats, &'static str> {
        self.advance(1, closed)
    }

    /// Compatibility shorthand for a closure in the first region.
    pub fn advance(&mut self, count: usize, closed: Option<usize>) -> Result<Stats, &'static str> {
        self.advance_in(count, 0, closed)
    }

    // Validate before dispatch so a bad command cannot partially advance the world.
    fn check(
        &self,
        count: usize,
        region: usize,
        closed: Option<usize>,
    ) -> Result<(), &'static str> {
        if !(1..=120).contains(&count) {
            return Err("Expected 1 to 120 steps");
        }
        self.regions
            .get(region)
            .ok_or("Unknown network region")?
            .world
            .map
            .check(closed)
    }

    /// Step every region. Only the selected origin index receives the closure.
    /// Moving a closure to another region also reopens the previous one.
    pub fn advance_in(
        &mut self,
        count: usize,
        region: usize,
        closed: Option<usize>,
    ) -> Result<Stats, &'static str> {
        self.check(count, region, closed)?;
        let step = |(index, r): (usize, &mut Region)| -> Result<(), &'static str> {
            let edge = if index == region { closed } else { None };
            for _ in 0..count {
                r.world.step(edge)?;
            }
            Ok(())
        };
        #[cfg(not(target_family = "wasm"))]
        if self.parallel {
            let regions = self.regions.len();
            let agents = self.len();
            self.schedule.run(
                regions,
                agents,
                schedule::Job::Advance(count),
                |pool| match pool {
                    Some(p) => {
                        let grain = (regions / (p.current_num_threads() * 8)).max(1);
                        p.install(|| {
                            self.regions
                                .par_iter_mut()
                                .enumerate()
                                .with_min_len(grain)
                                .try_for_each(step)
                        })
                    }
                    None => self.regions.iter_mut().enumerate().try_for_each(step),
                },
            )?;
            return Ok(self.reduce());
        }
        self.regions.iter_mut().enumerate().try_for_each(step)?;
        Ok(self.reduce())
    }

    /// Advance and write [x, z, forward_x, forward_z] in stable ID order.
    /// All regions participate. For clipped views use advance + write_instances.
    /// Catch-up emits only on the final step and retains the caller's storage.
    pub fn advance_planar(
        &mut self,
        count: usize,
        closed: Option<usize>,
        output: &mut Vec<[f32; 4]>,
    ) -> Result<Stats, &'static str> {
        self.advance_planar_in(count, 0, closed, output)
    }

    /// Same closure semantics as advance_in, with a fused final projection.
    pub fn advance_planar_in(
        &mut self,
        count: usize,
        region: usize,
        closed: Option<usize>,
        output: &mut Vec<[f32; 4]>,
    ) -> Result<Stats, &'static str> {
        self.check(count, region, closed)?;
        let size = self.regions[0].world.agents.len();
        output.resize(self.len(), [0.; 4]);
        if size == 0 {
            return self.advance_in(count, region, closed);
        }
        let step = |(r, rows): (&mut Region, &mut [[f32; 4]])| {
            let edge = if r.base == region * size {
                closed
            } else {
                None
            };
            for _ in 1..count {
                r.world.step(edge)?;
            }
            let [x, z] = r.origin;
            r.world.step_with(edge.as_slice(), |i, a, projection| {
                let p = projection.pose(i, a);
                rows[i] = [
                    (p.position[0] + x) as f32,
                    (p.position[1] + z) as f32,
                    p.forward[0] as f32,
                    p.forward[1] as f32,
                ];
            })?;
            Ok::<_, &'static str>(())
        };
        let serial = |regions: &mut [Region], dst: &mut [[f32; 4]]| {
            regions
                .iter_mut()
                .zip(dst.chunks_exact_mut(size))
                .try_for_each(step)
        };
        #[cfg(not(target_family = "wasm"))]
        if self.parallel {
            let regions = self.regions.len();
            self.schedule
                .run(regions, self.len(), schedule::Job::Fused(count), |pool| {
                    let Some(pool) = pool else {
                        return serial(&mut self.regions, output);
                    };
                    let grain = (regions / (pool.current_num_threads() * 8)).max(1);
                    pool.install(|| {
                        self.regions
                            .par_iter_mut()
                            .zip(output.par_chunks_exact_mut(size))
                            .with_min_len(grain)
                            .try_for_each(step)
                    })
                })?;
            return Ok(self.reduce());
        }
        serial(&mut self.regions, output)?;
        Ok(self.reduce())
    }

    fn reduce(&mut self) -> Stats {
        let mut totals = Stats {
            tick: self.regions[0].world.stats.tick,
            ..Stats::default()
        };
        self.moving = 0;
        for region in &self.regions {
            let s = region.world.stats;
            totals.delivered += s.delivered;
            totals.stranded += s.stranded;
            totals.rerouted += s.rerouted;
            totals.occupants += s.occupants;
            totals.violations += s.violations;
            totals.waiting += s.waiting;
            self.moving += region.world.moving;
        }
        self.stats = totals;
        totals
    }

    fn covers(&self, [x0, z0, x1, z1]: Bounds) -> bool {
        let [left, near, right, far] = self.area;
        x0 <= left && z0 <= near && x1 >= right && z1 >= far
    }

    /// Inclusive [min_x, min_z, max_x, max_z]. Use infinities for all.
    /// Rejected regions do no per-agent pose calculation.
    pub fn poses(&self, view: Bounds) -> impl Iterator<Item = Pose> + '_ {
        let [x0, z0, x1, z1] = view;
        self.regions
            .iter()
            .filter(move |r| r.intersects(view))
            .flat_map(|r| r.world.poses().map(|p| r.translate(p)))
            .filter(move |p| {
                let [x, z] = p.position;
                x >= x0 && x <= x1 && z >= z0 && z <= z1
            })
    }

    /// Fill a caller-owned target without a full intermediate pose array.
    /// Full windows have a dense layout and can be partitioned by stable ID.
    pub fn write_instances<T: Send + Sync>(
        &self,
        view: Bounds,
        dst: &mut Vec<T>,
        f: impl Fn(Pose) -> T + Send + Sync,
    ) {
        if !self.covers(view) {
            #[cfg(not(target_family = "wasm"))]
            self.schedule.local();
            dst.clear();
            dst.extend(self.poses(view).map(f));
            return;
        }
        let serial = |dst: &mut Vec<T>| {
            dst.clear();
            dst.reserve(self.len());
            for r in &self.regions {
                dst.extend(r.world.poses().map(|p| f(r.translate(p))));
            }
        };
        #[cfg(not(target_family = "wasm"))]
        if self.parallel {
            self.schedule.run(
                self.regions.len(),
                self.len(),
                schedule::Job::Export(size_of::<T>()),
                |pool| {
                    let Some(pool) = pool else { return serial(dst) };
                    let size = self.regions[0].world.agents.len();
                    let grain = (self.regions.len() / (pool.current_num_threads() * 8)).max(1);
                    pool.install(|| {
                        if dst.len() == self.len() {
                            // The common retained-buffer path writes contiguous
                            // regions without a division or a lookup per pose.
                            self.regions
                                .par_iter()
                                .zip(dst.par_chunks_mut(size))
                                .with_min_len(grain)
                                .for_each(|(r, output)| {
                                    for (item, pose) in output.iter_mut().zip(r.world.poses()) {
                                        *item = f(r.translate(pose));
                                    }
                                });
                        } else {
                            (0..self.len())
                                .into_par_iter()
                                .with_min_len(grain * size)
                                .map(|id| {
                                    let r = &self.regions[id / size];
                                    f(r.translate(r.world.pose(id % size)))
                                })
                                .collect_into_vec(dst);
                        }
                    });
                },
            );
            return;
        }
        serial(dst);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    const ROAD: [[f64; 2]; 3] = [[0., 0.], [20., 0.], [40., 0.]];
    const EDGES: [[usize; 2]; 2] = [[0, 1], [1, 2]];
    const A: Start = Start {
        from: 0,
        to: 1,
        progress: 14.,
        cruise: 12.,
        goal: 2,
    };
    const ALL: Bounds = [
        f64::NEG_INFINITY,
        f64::NEG_INFINITY,
        f64::INFINITY,
        f64::INFINITY,
    ];

    #[test]
    fn legacy_first_region_detours_and_reopening_restores_shared_routes() {
        let mut world = NetworkRegions::with_speeds(
            &ROAD,
            &EDGES,
            &[A],
            1.,
            4.,
            &[[0., 0.], [100., -100.]],
            &[1., 0.5],
        )
        .unwrap();
        let mut other = Network::new(&ROAD, &EDGES, &[Start { cruise: 6., ..A }], 1., 4.).unwrap();
        let shared = world.regions[1].world.next.clone();
        assert!(Arc::ptr_eq(
            &world.regions[0].world.map,
            &world.regions[1].world.map
        ));
        assert!(Arc::ptr_eq(&world.regions[0].world.next, &shared));
        assert_eq!(world.poses(ALL).nth(1).unwrap().speed, 6.);
        assert_eq!(world.moving(), 0);
        for t in 1..=60 {
            let stats = world.step((t <= 30).then_some(1)).unwrap();
            other.step(None).unwrap();
            let mut p = other.poses().next().unwrap();
            p.id = 1;
            p.position[0] += 100.;
            p.position[1] -= 100.;
            assert_eq!(world.poses(ALL).nth(1), Some(p));
            assert_eq!(
                world.moving(),
                world.poses(ALL).filter(|p| p.speed > 1e-7).count()
            );
            assert_eq!(stats.tick, t);
            assert_eq!(stats.stranded, usize::from(t <= 30));
            assert!(Arc::ptr_eq(&world.regions[1].world.next, &shared));
            assert_eq!(Arc::ptr_eq(&world.regions[0].world.next, &shared), t > 30);
            if t == 30 {
                assert_eq!(world.moving(), 1);
            }
        }
        assert_eq!(world.moving(), 2);
    }

    #[test]
    fn routing_target_is_independent_of_view_order_and_projection_path() {
        let make = |origins: &[[f64; 2]]| {
            NetworkRegions::new(&ROAD, &EDGES, &[A], 1., 4., origins).unwrap()
        };
        let mut original = make(&[[0., 0.], [100., 0.]]);
        original.set_parallel(false);
        let mut swapped = make(&[[100., 0.], [0., 0.]]);
        let mut rows = Vec::new();
        for (region, edge) in [(0, Some(1)), (1, Some(1)), (1, None)] {
            let expected = original.advance_in(30, region, edge).unwrap();
            assert_eq!(
                swapped
                    .advance_planar_in(30, 1 - region, edge, &mut rows)
                    .unwrap(),
                expected
            );
            assert_eq!(original.regions[region].world.closed, edge.as_slice());
            assert_eq!(swapped.regions[1 - region].world.closed, edge.as_slice());
            assert!(swapped.regions[region].world.closed.is_empty());
            for (pose, row) in original.poses(ALL).zip(rows.iter().rev()) {
                assert_eq!(row[..2], pose.position.map(|n| n as f32));
                assert_eq!(row[2..], pose.forward.map(|n| n as f32));
            }
        }
        let prior = rows.clone();
        assert!(swapped.advance_planar_in(1, 2, Some(1), &mut rows).is_err());
        assert!(swapped.advance_in(1, 2, Some(1)).is_err());
        assert_eq!(rows, prior);
        assert_eq!(swapped.stats(), original.stats());
    }

    #[test]
    fn view_uses_global_ids_and_does_not_freeze_hidden_regions() {
        let mut world = NetworkRegions::new(
            &ROAD,
            &EDGES,
            &[A, Start { progress: 6., ..A }],
            1.,
            4.,
            &[[0., 0.], [100., -100.], [200., -200.]],
        )
        .unwrap();
        let mut ids = Vec::new();
        world.write_instances(ALL, &mut ids, |p| p.id);
        assert_eq!(ids, [0, 1, 2, 3, 4, 5]);
        world.write_instances([106., -99., 106., -99.], &mut ids, |p| p.id);
        assert_eq!(ids, [3]);
        let view = [111., -99., 115., -99.];
        world.write_instances(view, &mut ids, |p| p.id);
        assert_eq!(ids, [2]);
        world.write_instances([-100., -100., -90., -90.], &mut ids, |p| p.id);
        assert!(ids.is_empty());
        world.advance(30, None).unwrap();
        world.write_instances(view, &mut ids, |p| p.id);
        assert_eq!(ids, [3]);
        assert_eq!(world.stats().tick, 30);
        assert_eq!(world.moving(), 6);
    }

    #[test]
    fn batch_and_parallel_paths_preserve_every_pose_and_stat() {
        let nodes: Vec<_> = (0..=64).map(|i| [20. * i as f64, 0.]).collect();
        let edges: Vec<_> = (0..64).map(|i| [i, i + 1]).collect();
        let agents: Vec<_> = (0..64)
            .map(|i| Start {
                from: i,
                to: i + 1,
                goal: (i + 2) % 65,
                ..A
            })
            .collect();
        let origins: Vec<_> = (0..64).map(|i| [0., 50. * i as f64]).collect();
        let speeds: Vec<_> = (0..64).map(|i| 0.8 + i as f64 / 100.).collect();
        let create = || {
            NetworkRegions::with_speeds(&nodes, &edges, &agents, 1., 4., &origins, &speeds).unwrap()
        };
        let mut serial = create();
        serial.set_parallel(false);
        let mut threaded = create();
        let mut poses = Vec::new();
        for closure in [None, Some(13), Some(45), None] {
            for _ in 0..30 {
                serial.step(closure).unwrap();
            }
            assert_eq!(threaded.advance(30, closure).unwrap(), serial.stats());
            assert_eq!(threaded.moving(), serial.moving());
            for view in [ALL, [310., 50., 510., 200.]] {
                threaded.write_instances(view, &mut poses, |p| p);
                assert!(serial.poses(view).eq(poses.iter().copied()));
            }
        }
    }

    #[cfg(not(target_family = "wasm"))]
    #[test]
    fn repeated_worlds_share_workers_but_release_all_region_state() {
        let origins: Vec<_> = (0..4096).map(|i| [i as f64 * 80., 0.]).collect();
        let workers = schedule::pool().map(std::ptr::from_ref);
        let mut dst = Vec::new();
        for _ in 0..3 {
            let mut world = NetworkRegions::new(&ROAD, &EDGES, &[A], 1., 4., &origins).unwrap();
            assert_eq!(schedule::pool().map(std::ptr::from_ref), workers);
            let topology = Arc::downgrade(&world.regions[0].world.map);
            let routes = Arc::downgrade(&world.regions[0].world.next);
            world.advance(5, Some(1)).unwrap();
            world.write_instances(ALL, &mut dst, |p| p.id);
            assert_eq!(dst.len(), world.len());
            let view = [-10., -10., 50., 10.];
            world.write_instances(view, &mut dst, |p| {
                assert_eq!(p.id, 0, "offscreen agent reached matrix generation");
                p.id
            });
            assert_eq!(dst, [0]);
            drop(world);
            assert!(topology.upgrade().is_none());
            assert!(routes.upgrade().is_none());
        }
    }

    #[test]
    fn retained_and_clipped_planar_exports_remain_serial_equivalent() {
        // Above both native adaptive thresholds. Reuse the same output
        // across the probe window, view changes and manual overrides.
        let origins: Vec<_> = (0..1024).map(|i| [0., 50. * i as f64]).collect();
        let nodes: Vec<_> = (0..=32).map(|i| [20. * i as f64, 0.]).collect();
        let edges: Vec<_> = (0..32).map(|i| [i, i + 1]).collect();
        let agents: Vec<_> = (0..32)
            .map(|i| Start {
                from: i,
                to: i + 1,
                goal: i + 1,
                ..A
            })
            .collect();
        let create = || NetworkRegions::new(&nodes, &edges, &agents, 1., 4., &origins).unwrap();
        let mut threaded = create();
        let mut serial = create();
        serial.set_parallel(false);
        let mut compact = Vec::new();
        let mut expected = Vec::new();
        let planar = |p: Pose| {
            [
                p.position[0] as f32,
                p.position[1] as f32,
                p.forward[0] as f32,
                p.forward[1] as f32,
            ]
        };
        for i in 0..16 {
            threaded.set_parallel(i != 13);
            let closed = (4..11).contains(&i).then_some(5);
            assert_eq!(threaded.step(closed), serial.step(closed));
            assert_eq!(threaded.moving(), serial.moving());
            let view = if i == 12 { [-1., -1., 700., 5.] } else { ALL };
            threaded.write_instances(view, &mut compact, planar);
            serial.write_instances(view, &mut expected, planar);
            assert_eq!(compact, expected);
            assert_eq!(serial.worker_count(), 1);
            assert_eq!(serial.export_worker_count(), 1);
            if i == 12 {
                assert_eq!(compact.len(), 32);
                assert_eq!(threaded.export_worker_count(), 1);
            }
            if i == 13 {
                assert_eq!(threaded.worker_count(), 1);
                assert_eq!(threaded.export_worker_count(), 1);
            }
            assert!(threaded.worker_count() <= threaded.worker_limit());
            assert!(threaded.export_worker_count() <= threaded.worker_limit());
        }
    }

    #[test]
    fn fused_output_is_bit_exact_through_queues_turns_and_multi_step_detours() {
        let nodes = [[0., 0.], [20., 0.], [20., 20.], [0., 20.]];
        let edges = [[0, 1], [1, 2], [2, 3], [3, 0]];
        let agents: Vec<_> = (0..4)
            .flat_map(|i| {
                [14., 10., 6.].map(move |progress| Start {
                    from: i,
                    to: (i + 1) % 4,
                    progress,
                    cruise: 24. - progress,
                    goal: (i + 2) % 4,
                })
            })
            .collect();
        let origins: Vec<_> = (0..2800).map(|i| [i as f64 * 20.13, -11.17]).collect();
        let speeds: Vec<_> = (0..2800).map(|i| 0.8 + (i % 5) as f64 / 8.).collect();
        let create = || {
            NetworkRegions::with_speeds(&nodes, &edges, &agents, 1.35, 4., &origins, &speeds)
                .unwrap()
        };
        let mut serial = create();
        serial.set_parallel(false);
        let mut fused = create();
        let mut output = vec![[f32::NAN; 4]; fused.len() + 1];
        let initial = output.as_ptr();
        for i in 0..17 {
            let steps = match i {
                0 => 10,
                5 => 9,
                9 => 6,
                _ => 1,
            };
            let closed = (4..11).contains(&i).then_some(1);
            fused.set_parallel(i != 15);
            assert_eq!(
                fused.advance_planar(steps, closed, &mut output),
                serial.advance(steps, closed)
            );
            assert_eq!(fused.worker_count(), fused.export_worker_count());
            assert_eq!(fused.moving(), serial.moving());
            assert_eq!(output.len(), serial.len());
            assert_eq!(output.as_ptr(), initial);
            assert!(fused.poses(ALL).eq(serial.poses(ALL)));
            for p in serial.poses(ALL) {
                let [x, z] = p.position;
                let [dx, dz] = p.forward;
                assert_eq!(
                    output[p.id].map(f32::to_bits),
                    [x, z, dx, dz].map(|v| (v as f32).to_bits())
                );
            }
        }
    }

    #[test]
    fn empty_and_invalid_fused_steps_keep_the_output_contract() {
        let mut empty = NetworkRegions::new(&ROAD, &EDGES, &[], 1., 4., &[[0., 0.]]).unwrap();
        let mut dst = vec![[1.; 4]];
        for invalid in [(0, None), (121, None), (1, Some(5))] {
            assert!(
                empty
                    .advance_planar(invalid.0, invalid.1, &mut dst)
                    .is_err()
            );
            assert_eq!(empty.stats().tick, 0);
            assert_eq!(dst, [[1.; 4]]);
        }
        assert_eq!(empty.advance_planar(3, None, &mut dst).unwrap().tick, 3);
        assert!(dst.is_empty());
    }

    #[test]
    fn invalid_inputs_cannot_partially_advance_a_world() {
        let create = |origins: &[[f64; 2]], speeds: &[f64]| {
            NetworkRegions::with_speeds(&ROAD, &EDGES, &[A], 1., 4., origins, speeds)
        };
        assert!(create(&[], &[]).is_err());
        assert!(create(&[[f64::NAN, 0.]], &[]).is_err());
        for scales in [&[0.][..], &[21.], &[1., 1.], &[f64::INFINITY]] {
            assert!(create(&[[0., 0.]], scales).is_err());
        }
        let mut w = create(&[[0., 0.]], &[]).unwrap();
        let mut single = Network::new(&ROAD, &EDGES, &[A], 1., 4.).unwrap();
        assert!(w.advance(0, None).is_err());
        assert!(w.advance(121, None).is_err());
        assert!(w.advance(2, Some(2)).is_err());
        assert_eq!(w.stats(), single.stats());
        assert_eq!(w.step(None), single.step(None));
        assert!(w.poses(ALL).eq(single.poses()));
        let mut empty =
            NetworkRegions::new(&ROAD, &EDGES, &[], 1., 4., &[[0., 0.], [0., 0.]]).unwrap();
        assert!(empty.is_empty());
        empty.step(Some(1)).unwrap();
        assert!(empty.regions[1].world.closed.is_empty());
    }
}
