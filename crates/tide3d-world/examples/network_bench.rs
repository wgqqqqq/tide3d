//! cargo run --locked -p tide3d-world --release --example network_bench
//! Single-threaded world only. Excludes graphics, JS and packet transport.
use std::hint::black_box;
use std::time::Instant;
use tide3d_world::network::{Network, Start};

const RUNS: usize = 7;
const STEADY_STEPS: usize = 599;
const SAMPLES: usize = 30;

struct Grid {
    nodes: Vec<[f64; 2]>,
    edges: Vec<[usize; 2]>,
    fleet: Vec<Start>,
    bridge: usize,
}

fn grid(side: usize, count: usize, pitch: f64) -> Grid {
    let mut nodes = Vec::new();
    let mut edges = Vec::new();
    for i in 0..side * side {
        nodes.push([(i % side) as f64 * pitch, (i / side) as f64 * pitch]);
        if i % side + 1 < side {
            edges.push([i, i + 1]);
        }
        if i / side + 1 < side {
            edges.push([i, i + side]);
        }
    }
    // 47 is coprime to both grids' directed edge counts.
    let fleet = (0..count)
        .map(|id| {
            let lane = id * 47 % (edges.len() * 2);
            let [a, b] = edges[lane / 2];
            let (from, to) = if lane % 2 == 0 { (a, b) } else { (b, a) };
            let goal = (from + (1 + id % 3) * side + 1 + id % 5) % nodes.len();
            Start {
                from,
                to,
                progress: pitch * 0.5,
                cruise: 8. + (id % 6) as f64,
                goal,
            }
        })
        .collect();
    Grid {
        nodes,
        bridge: edges.len() / 2,
        edges,
        fleet,
    }
}

fn signature(net: &Network, mut sum: u64) -> u64 {
    let mut add = |v| sum = sum.rotate_left(9).wrapping_mul(31) ^ v;
    let s = net.stats();
    assert_eq!((s.violations, s.stranded), (0, 0));
    add(s.tick);
    add(s.delivered);
    add(s.waiting as u64);
    add(s.occupants as u64);
    add(s.rerouted);
    for a in net.poses() {
        for x in [
            a.position[0],
            a.position[1],
            a.forward[0],
            a.forward[1],
            a.progress,
            a.speed,
        ] {
            add(x.to_bits());
        }
        for i in [a.id, a.from, a.to, a.goal] {
            add(i as u64);
        }
        add(a.trips);
    }
    sum
}

// Each phase begins with one measured transition then 599 ordinary ticks.
// Checkpoints and reading the poses stay outside the step timings.
fn benchmark(g: &Grid) -> ([f64; 6], u64, u64) {
    let mut times = [0.; 6];
    let start = Instant::now();
    let mut net = Network::new(&g.nodes, &g.edges, &g.fleet, 1.35, 4.).unwrap();
    times[0] = start.elapsed().as_secs_f64() * 1e6;
    let mut sum = 0;
    let mut delivered = 0;
    for (phase, closed) in [None, Some(g.bridge), None, Some(g.bridge), None]
        .into_iter()
        .enumerate()
    {
        let start = Instant::now();
        black_box(net.step(closed).unwrap());
        if (1..=3).contains(&phase) {
            times[phase] = start.elapsed().as_secs_f64() * 1e6;
        }
        sum = signature(&net, sum);
        let start = Instant::now();
        for _ in 0..STEADY_STEPS {
            black_box(net.step(closed).unwrap());
        }
        times[4] += start.elapsed().as_secs_f64() * 1e6 / (5 * STEADY_STEPS) as f64;
        sum = signature(&net, sum);
        if phase == 2 {
            delivered = net.stats().delivered;
        }
        let start = Instant::now();
        for _ in 0..SAMPLES {
            for a in net.poses() {
                black_box(a);
            }
        }
        times[5] += start.elapsed().as_secs_f64() * 1e6 / (5 * SAMPLES) as f64;
    }
    assert!(net.stats().delivered > delivered);
    (times, sum, net.stats().delivered)
}

fn main() {
    println!(
        "Median of {RUNS} runs after 1 warmup, 3,000 ticks per run, microseconds per operation"
    );
    for g in [grid(9, 100, 20.), grid(20, 1000, 32.)] {
        let (_, expected, delivered) = benchmark(&g);
        let mut timings = [[0.; RUNS]; 6];
        for i in 0..RUNS {
            let (measurements, sum, _) = benchmark(&g);
            assert_eq!(sum, expected);
            for (times, us) in timings.iter_mut().zip(measurements) {
                times[i] = us;
            }
        }
        let [init, close, reopen, repeat, step, poses] = timings.map(|mut t| {
            t.sort_by(f64::total_cmp);
            t[RUNS / 2]
        });
        println!(
            "agents={} nodes={} init={init:.2} close={close:.2} reopen={reopen:.2} repeat={repeat:.2} steady_step={step:.2} poses={poses:.2} delivered={delivered} signature={expected:016x}",
            g.fleet.len(),
            g.nodes.len(),
        );
    }
}
