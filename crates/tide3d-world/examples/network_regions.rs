//! cargo run --locked --release -p tide3d-world --example network_regions
//! Fixed work per tick; excludes rendering, GPU uploads and JS. Each timed
//! export uses retained buffers for the compact and legacy formats.
//! TIDE_WORLD_WORKERS=auto|1|2|4|6 selects the native process policy.
//! Pass --batch to time 6 steps per call, keeping 480 simulated ticks.
//! Pass --fusion to compare the separate and fused full planar paths every call.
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

fn planar(p: Pose) -> [f32; 4] {
    let [x, z] = p.position.map(|v| v as f32);
    let [dx, dz] = p.forward.map(|v| v as f32);
    [x, z, dx, dz]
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

#[derive(Debug, Default, Clone, Copy)]
struct Usage {
    max_step: usize,
    max_export: usize,
    serial_steps: usize,
    serial_exports: usize,
}
fn trial(n: usize, parallel: bool, steps: usize, fusion: Option<bool>) -> ([f64; 5], Check, Usage) {
    let (mut world, bridge) = city(n);
    world.set_parallel(parallel);
    let mut check = Check {
        delivered: 0,
        moving: 0,
        min_moving: world.len(),
        visible: 0,
        signature: 0,
    };
    let mut usage = Usage::default();
    let mut dst = Vec::with_capacity(world.len());
    let mut local = Vec::new();
    let mut compact = Vec::with_capacity(world.len());
    let mut local_compact = Vec::new();
    let mut small = 0.;
    let mut near_small = 0.;
    let mut ticks = 0.;
    let mut full = 0.;
    let mut near = 0.;
    const STEPS: usize = 480;
    let interval = if steps == 1 { 15 } else { 12 };
    for t in (0..STEPS).step_by(steps) {
        let start = Instant::now();
        let closed = (120..360).contains(&t).then_some(bridge);
        if fusion == Some(true) {
            world.advance_planar(steps, closed, &mut compact).unwrap();
        } else {
            world.advance(steps, closed).unwrap();
            if fusion == Some(false) {
                world.write_instances(ALL, &mut compact, planar);
            }
        }
        ticks += start.elapsed().as_secs_f64();
        black_box(&compact);
        usage.max_step = usage.max_step.max(world.worker_count());
        usage.serial_steps += usize::from(world.worker_count() == 1);
        check.sample(&world);
        if (t + steps).is_multiple_of(interval) {
            if fusion.is_none() {
                let start = Instant::now();
                world.write_instances(ALL, &mut compact, planar);
                small += start.elapsed().as_secs_f64();
            }
            usage.max_export = usage.max_export.max(world.export_worker_count());
            usage.serial_exports += usize::from(world.export_worker_count() == 1);
            let start = Instant::now();
            world.write_instances(LOCAL, &mut local_compact, planar);
            near_small += start.elapsed().as_secs_f64();
            assert_eq!(world.export_worker_count(), 1);
            let start = Instant::now();
            world.write_instances(ALL, &mut dst, instance);
            full += start.elapsed().as_secs_f64();
            assert_eq!(dst.len(), world.len());
            check.include(black_box(&dst));
            assert_eq!(compact.len(), dst.len());
            for (a, b) in compact.iter().zip(&dst) {
                assert_eq!(
                    a.map(f32::to_bits),
                    [b[12], b[14], b[2], -b[0]].map(f32::to_bits)
                );
            }
            let start = Instant::now();
            world.write_instances(LOCAL, &mut local, instance);
            near += start.elapsed().as_secs_f64();
            check.visible = local.len();
            assert_eq!(check.visible, 100);
            check.include(black_box(&local));
            assert_eq!(local_compact, compact[..100]);
        }
    }
    assert!(check.min_moving > world.len() / 2);
    assert!(world.stats().rerouted > 0 && check.delivered > 0);
    let us = 1e6 / STEPS as f64;
    let export_us = us * interval as f64;
    (
        [
            ticks * us,
            full * export_us,
            near * export_us,
            small * export_us,
            near_small * export_us,
        ],
        check,
        usage,
    )
}

fn fusion_comparison(steps: usize) {
    let mut rows = vec![];
    for n in [100, 1000] {
        let (_, expected, _) = trial(n, false, steps, Some(false));
        for parallel in [false, true] {
            let mut samples = [[0.; RUNS]; 2];
            for run in 0..=RUNS {
                for first in 0..2 {
                    let mode = (run + first) % 2;
                    let (times, check, _) = trial(n, parallel, steps, Some(mode == 1));
                    assert_eq!(expected, check);
                    if run > 0 {
                        samples[mode][run - 1] = times[0] * steps as f64;
                    }
                }
            }
            let [separate, fused] = samples.map(|mut a| {
                a.sort_by(f64::total_cmp);
                (a[RUNS / 2] * 1000.).round() / 1000.
            });
            rows.push(json!({"agents":n*100, "parallel":parallel,
                "separateUs":separate, "fusedUs":fused, "signature":format!("{:016x}",expected.signature)}));
        }
    }
    println!(
        "{}",
        json!({"clockHz":60,"ticks":480,"stepsPerCall":steps,"warmups":1,"runs":RUNS,
        "measurement":"Median of run means, microseconds per advance + full planar output every call. No JS, upload or GPU.",
        "requested":std::env::var("TIDE_WORLD_WORKERS").unwrap_or_else(|_|"auto".into()),"rows":rows})
    );
}

fn main() {
    let steps = if std::env::args().any(|s| s == "--batch") {
        6
    } else {
        1
    };
    if std::env::args().any(|s| s == "--fusion") {
        return fusion_comparison(steps);
    }
    let mut rows = Vec::new();
    for n in [100, 1000] {
        let mut timings = [[[0.; RUNS]; 5]; 2];
        let mut totals = [Usage::default(); 2];
        let (_, expected, _) = trial(n, false, steps, None);
        let (_, threaded, _) = trial(n, true, steps, None);
        if steps == 1 {
            // The original 480-tick matrix + ID signature from round 27.
            let signature = if n == 100 {
                0x04a06120552b61af
            } else {
                0x0eb76302af38f01b
            };
            assert_eq!(expected.signature, signature);
        }

        assert_eq!(expected, threaded);
        for i in 0..RUNS {
            for order in 0..2 {
                let index = (order + i) % 2;
                let (times, observed, usage) = trial(n, index == 1, steps, None);
                let total = &mut totals[index];
                total.max_step = total.max_step.max(usage.max_step);
                total.max_export = total.max_export.max(usage.max_export);
                total.serial_steps += usage.serial_steps;
                total.serial_exports += usage.serial_exports;
                assert_eq!(observed, expected);
                for (slot, t) in timings[index].iter_mut().zip(times) {
                    slot[i] = t;
                }
            }
        }
        for (index, values) in timings.into_iter().enumerate() {
            let [step, full, local, compact, local_compact] = values.map(|mut a| {
                a.sort_by(f64::total_cmp);
                (a[RUNS / 2] * 1000.).round() / 1000.
            });
            let u = totals[index];
            rows.push(json!({"agents":n*100,"parallel":index==1, "workers":u.max_step,
                "exportWorkers":u.max_export, "serialCalls":u.serial_steps, "serialExports":u.serial_exports,
                "compactUs":compact, "localCompactUs":local_compact,
                "stepUs":step,"fullExportUs":full,"localExportUs":local,
                "delivered":expected.delivered,"moving":expected.moving,"minMoving":expected.min_moving,
                "localVisible":expected.visible,"signature":format!("{:016x}",expected.signature)}));
        }
    }
    println!(
        "{}",
        json!({"clockHz":60,"ticks":480,"closedAfter":120,"openAfter":360,"regionsIndependent":true,
      "warmups":1,"runs":RUNS,"stepsPerCall":steps,"exportInterval":if steps==1{15}else{12},
      "requested":std::env::var("TIDE_WORLD_WORKERS").unwrap_or_else(|_|"auto".into()),
      "measurement":"Median of run means, microseconds per tick and per export (compact 16B or matrix + ID 68B). No bindings or GPU.",
      "rows":rows})
    );
}
