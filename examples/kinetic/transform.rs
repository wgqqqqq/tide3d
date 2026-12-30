//! CPU arithmetic only. Build and compare with `node examples/kinetic/transform.mjs`.
use std::hint::black_box;
use std::io::{self, Write};
use std::time::Instant;

// JS evaluates at f64 precision, then setMatrixAt stores columns in Float32Array.
fn update(matrices: &mut [[f32; 16]], time: f64) {
    let count = matrices.len();
    let rows = (count as f64 / 2.).sqrt().round() as usize;
    let width = count as f64 / rows as f64;
    for j in 0..rows {
        let band = &mut matrices[j * count / rows..(j + 1) * count / rows];
        let length = band.len() as f64;
        let v = (j as f64 + 0.5) / rows as f64 - 0.5;
        let shift = 0.021 * (6. * v + time).sin();
        let stagger = if j % 2 == 1 { 0.75 } else { 0.25 };
        for (i, matrix) in band.iter_mut().enumerate() {
            let u = (i as f64 + stagger) / length - 0.5;
            let (a, b) = (8. * u + 2. * v - 1.64 * time).sin_cos();
            let (c, d) = (13. * u - 7. * v + 2.2 * time).sin_cos();
            let x = width * (u + shift);
            let y = width * (0.41 * v + 0.052 * a + 0.012 * c);
            let z = width * (0.069 * b - 0.025 * d);
            let (sx, cx) = (0.17 + 0.58 * c - 0.29 * a).sin_cos();
            let (sy, cy) = (0.49 * a + 0.4 * d).sin_cos();
            #[rustfmt::skip]
            let columns = [
                cy, 0., -sy, 0.,
                sy * sx, cx, cy * sx, 0.,
                sy * cx, -sx, cy * cx, 0.,
                x, y, z, 1.,
            ];
            *matrix = columns.map(|n| n as f32);
        }
    }
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut args = std::env::args().skip(1);
    let count: usize = args.next().ok_or("expected instance count")?.parse()?;
    let warmup: usize = args.next().ok_or("expected warmup frames")?.parse()?;
    let frames: usize = args.next().ok_or("expected measured frames")?.parse()?;
    let hz: f64 = args.next().ok_or("expected sampling rate")?.parse()?;
    if count == 0 || frames == 0 || !hz.is_finite() || hz <= 0. {
        return Err("expected positive count, frames and rate".into());
    }
    let mut matrices = vec![[0.; 16]; count];
    let mut samples = Vec::with_capacity(frames);
    for tick in 0..warmup + frames {
        let time = black_box((tick as f64 - warmup as f64) / hz);
        let start = Instant::now();
        update(&mut matrices, time);
        black_box(matrices.as_slice());
        let elapsed = start.elapsed();
        if tick >= warmup {
            samples.push(elapsed.as_nanos() as u64);
        }
    }

    // Little endian: one u64 ns per sample, then one f32 matrix stream per checkpoint.
    let mut out = io::BufWriter::new(io::stdout().lock());
    for ns in samples {
        out.write_all(&ns.to_le_bytes())?;
    }
    for time in args {
        update(&mut matrices, time.parse()?);
        for value in matrices.as_flattened() {
            out.write_all(&value.to_le_bytes())?;
        }
    }
    out.flush()?;
    Ok(())
}
