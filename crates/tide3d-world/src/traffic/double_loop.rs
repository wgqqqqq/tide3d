//! The original mirrored pair of circuits, including its path parameters,
//! checkpoint, speed policy and metre-space projection.
use super::motion::{Circuit, Motion};

const CAPACITY: usize = 24;
const STRAIGHT: u32 = 56_100;
const TURN: u32 = 4_555;
const LAP: u32 = 2 * (STRAIGHT + TURN);
const FORK: u32 = 15_000;
const MERGE: u32 = 33_000;
const GAP: u32 = 3_800;

pub(super) const PATH: Circuit = Circuit {
    length: LAP,
    capacity: CAPACITY,
    spacing: GAP,
    fork: FORK,
    merge: MERGE,
    checkpoint: STRAIGHT,
    phase: 12_000,
    phase_stride: 1_877,
    speed: |id, diverted| {
        let cruise = 100 + (id * 17 + 5) % 46;
        if diverted { cruise * 2 / 3 } else { cruise }
    },
};

/// A mirrored pair fits up to 48 agents. Additional pairs form a rectangular
/// grid beyond the first row. Local -Z is forward. Units are metres.
#[derive(Clone, Copy, Debug)]
pub struct Layout {
    pub origin: [f64; 3],
    pub scale: f64,
    pub pairs_per_row: u32,
}

impl Default for Layout {
    fn default() -> Self {
        Self {
            origin: [0.; 3],
            scale: 1.,
            pairs_per_row: 16,
        }
    }
}

pub(super) fn project(layout: Layout, motion: &Motion, out: &mut [f32]) {
    let Layout {
        origin: [x, y, z],
        scale,
        pairs_per_row,
    } = layout;
    let mut positions = motion.positions();
    let matrices = out.as_chunks_mut::<16>().0;
    for (lane, group) in matrices.chunks_mut(CAPACITY).enumerate() {
        let sign = if lane % 2 == 0 { 1. } else { -1. };
        let pair = lane / 2;
        let (col, depth) = if pair == 0 {
            (0, 0.)
        } else {
            let n = pairs_per_row as usize;
            ((pair - 1) % n, 90. + ((pair - 1) / n) as f64 * 70.)
        };
        let column = 4.3 + col as f64 * 8.6;
        for (matrix, (p, diverted)) in group.iter_mut().zip(&mut positions) {
            let (offset, t, dx, dz) = pose(p, diverted);
            let px = x + scale * sign * (column + offset);
            let pz = z - scale * (depth + t);
            let a = (dz * scale) as f32;
            let b = (dx * sign * scale) as f32;
            *matrix = [
                a,
                0.,
                b,
                0.,
                0.,
                scale as f32,
                0.,
                0.,
                -b,
                0.,
                a,
                0.,
                px as f32,
                y as f32,
                pz as f32,
                1.,
            ];
        }
    }
}

fn pose(p: u32, diverted: bool) -> (f64, f64, f64, f64) {
    let (p, sign) = if p >= LAP / 2 {
        (p - LAP / 2, -1.)
    } else {
        (p, 1.)
    };
    let (mut x, mut t, mut dx, mut dz) = (-1.45, 16.45 + f64::from(p) * 0.001, 0., 1.);
    if p >= STRAIGHT {
        let (s, c) = (f64::from(p - STRAIGHT) * std::f64::consts::PI / f64::from(TURN)).sin_cos();
        (x, t, dx, dz) = (-1.45 * c, 72.55 + 1.45 * s, s, c);
    } else if diverted {
        let d = (p - FORK).min(MERGE - p);
        let u = (f64::from(d) / 5000.).min(1.);
        x += 1.2 * u * u * (3. - 2. * u);
        let k = if p - FORK < MERGE - p { 1.44 } else { -1.44 };
        let slope = k * u * (1. - u);
        dz = 1. / (1. + slope * slope).sqrt();
        dx = slope * dz;
    }
    if sign < 0. {
        (-x, 89. - t, -dx, -dz)
    } else {
        (x, t, dx, dz)
    }
}
