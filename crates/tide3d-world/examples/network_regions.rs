//! cargo run --locked --release -p tide3d-world --example network_regions
//! Fixed work per tick; excludes rendering, GPU uploads and JS. Each timed
//! export writes a 64-byte matrix + 4-byte stable ID into a retained buffer.
use serde_json::json;
use std::{hint::black_box, time::Instant};
use tide3d_world::network::{NetworkRegions, Pose, Start};

const ALL: [f64; 4] = [
    f64::NEG_INFINITY,
    f64::NEG_INFINITY,
    f64::INFINITY,
    f64::INFINITY,
];
const LOCAL: [f64; 4] = [-110., -110., 110., 110.];
const RUNS: usize = 5;

fn city(n: usize) -> (NetworkRegions, usize) {
    let mut nodes = Vec::new();
    let mut edges = Vec::new();
    for i in 0..81 {
        nodes.push([(i % 9) as f64 * 20. - 80., (i / 9) as f64 * 20. - 80.]);
        if i % 9 < 8 {
            edges.push([i, i + 1]);
        }
        if i < 72 {
            edges.push([i, i + 9]);
        }
    }
    let agents: Vec<_> = (0..100)
        .map(|i| {
            let [from, to] = edges[i * 23 % edges.len()];
            Start {
                from,
                to,
                progress: 4. + (i % 13) as f64,
                cruise: 7. + (i % 5) as f64,
                goal: (from + 2 + 9 * (i % 3)) % 81,
            }
        })
        .collect();
    let columns = (n as f64).sqrt().ceil() as usize;
    let center = (columns / 2) as f64;
    let mut origins = vec![[0., 0.]];
    for i in 0..n {
        let x = (i % columns) as f64 - center;
        let z = (i / columns) as f64 - center;
        if x != 0. || z != 0. {
            origins.push([x * 224., z * 224.]);
        }
        if origins.len() == n {
            break;
        }
    }
    let scales: Vec<_> = (0..n)
        .map(|i| {
            if i == 0 {
                1.
            } else {
                (86 + i * 17 % 28) as f64 / 100.
            }
        })
        .collect();
    let bridge = edges.iter().position(|e| *e == [40, 41]).unwrap();
    let world =
        NetworkRegions::with_speeds(&nodes, &edges, &agents, 1.35, 4., &origins, &scales).unwrap();
    (world, bridge)
}

fn instance(p: Pose) -> [f32; 17] {
    let [x, z] = p.position.map(|v| v as f32);
    let [dx, dz] = p.forward.map(|v| v as f32);
    [
        -dz,
        0.,
        dx,
        0.,
        0.,
        1.,
        0.,
        0.,
        -dx,
        0.,
        -dz,
        0.,
        x,
        0.,
        z,
        1.,
        p.id as f32,
    ]
}

#[derive(Debug, PartialEq, Eq)]
struct Check {
    delivered: u64,
    moving: usize,
    min_moving: usize,
    visible: usize,
    workers: usize,
    signature: u64,
}
impl Check {
    fn sample(&mut self, world: &NetworkRegions) {
        let s = world.stats();
        assert_eq!((s.stranded, s.violations), (0, 0));
        self.delivered = s.delivered;
        self.moving = world.moving();
        self.min_moving = self.min_moving.min(self.moving);
        let mut add = |x: u64| self.signature = self.signature.rotate_left(9).wrapping_mul(31) ^ x;
        for v in [
            s.tick,
            s.delivered,
            s.waiting as u64,
            s.rerouted,
            s.occupants as u64,
            self.moving as u64,
        ] {
            add(v);
        }
    }
    fn include(&mut self, items: &[[f32; 17]]) {
        for p in items {
            for v in p {
                self.signature =
                    self.signature.rotate_left(9).wrapping_mul(31) ^ u64::from(v.to_bits());
            }
        }
    }
}

fn trial(n: usize, parallel: bool) -> ([f64; 3], Check) {
    let (mut world, bridge) = city(n);
    world.set_parallel(parallel);
    let mut check = Check {
        delivered: 0,
        moving: 0,
        min_moving: world.len(),
        visible: 0,
        workers: world.worker_count(),
        signature: 0,
    };
    let mut dst = Vec::with_capacity(world.len());
    let mut ticks = 0.;
    let mut full = 0.;
    let mut near = 0.;
    const STEPS: usize = 480;
    for t in 0..STEPS {
        let start = Instant::now();
        world
            .step((120..360).contains(&t).then_some(bridge))
            .unwrap();
        ticks += start.elapsed().as_secs_f64();
        check.sample(&world);
        if (t + 1).is_multiple_of(15) {
            let start = Instant::now();
            world.write_instances(ALL, &mut dst, instance);
            full += start.elapsed().as_secs_f64();
            assert_eq!(dst.len(), world.len());
            check.include(black_box(&dst));
            let start = Instant::now();
            world.write_instances(LOCAL, &mut dst, instance);
            near += start.elapsed().as_secs_f64();
            check.visible = dst.len();
            assert_eq!(check.visible, 100);
            check.include(black_box(&dst));
        }
    }
    assert!(check.min_moving > world.len() / 2);
    assert!(world.stats().rerouted > 0 && check.delivered > 0);
    let us = 1e6 / STEPS as f64;
    ([ticks * us, full * 15. * us, near * 15. * us], check)
}

fn main() {
    let mut rows = Vec::new();
    for n in [100, 1000] {
        let mut timings = [[[0.; RUNS]; 3]; 2];
        let (_, mut expected) = trial(n, false);
        let (_, threaded) = trial(n, true);
        expected.workers = threaded.workers;
        assert_eq!(expected, threaded);
        for i in 0..RUNS {
            for order in 0..2 {
                let index = (order + i) % 2;
                let (times, mut observed) = trial(n, index == 1);
                observed.workers = expected.workers;
                assert_eq!(observed, expected);
                for (slot, t) in timings[index].iter_mut().zip(times) {
                    slot[i] = t;
                }
            }
        }
        for (index, values) in timings.into_iter().enumerate() {
            let [step, full, local] = values.map(|mut a| {
                a.sort_by(f64::total_cmp);
                (a[RUNS / 2] * 1000.).round() / 1000.
            });
            rows.push(json!({"agents":n*100,"workers":if index==0{1}else{expected.workers},
                "stepUs":step,"fullExportUs":full,"localExportUs":local,
                "delivered":expected.delivered,"moving":expected.moving,"minMoving":expected.min_moving,
                "localVisible":expected.visible,"signature":format!("{:016x}",expected.signature)}));
        }
    }
    println!(
        "{}",
        json!({"clockHz":60,"ticks":480,"closedAfter":120,"openAfter":360,"regionsIndependent":true,
      "warmups":1,"runs":RUNS,"measurement":"Median of run means, microseconds. Every 15th step exports 68 bytes/visible agent in full and local views. No bindings or GPU.",
      "rows":rows})
    );
}
