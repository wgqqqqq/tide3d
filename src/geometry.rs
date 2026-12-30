//! Bulk resource preparation for packed xyz geometry, including terrain tiles.
//! The caller chooses a worker budget. No GPU, JS, or scene state is needed.
use crate::world::Jobs;
mod cluster;
mod heightfield;
mod point_index;
mod primitives;
mod road;
mod scatter;
mod transform;
pub use cluster::cluster_proxy;
pub use heightfield::Heightfield;
pub use point_index::PointIndex2D;
pub use primitives::PrimitiveMesh;
pub use road::RoadProfile;
pub use scatter::compile_scatter;
pub use transform::AttributeTransform;

/// Triangle topology. Non-indexed positions form consecutive triples.
#[derive(Clone, Copy)]
pub enum Triangles<'a> {
    Flat,
    U16(&'a [u16]),
    U32(&'a [u32]),
}

fn face(a: [f32; 3], b: [f32; 3], c: [f32; 3]) -> [f64; 3] {
    let diff =
        |p: [f32; 3]| -> [f64; 3] { std::array::from_fn(|i| f64::from(p[i]) - f64::from(b[i])) };
    let [x, y, z] = diff(c);
    let [u, v, w] = diff(a);
    [y * w - z * v, z * u - x * w, x * v - y * u]
}

fn normalize(p: [f32; 3]) -> [f32; 3] {
    let v = p.map(f64::from);
    let len = v.iter().map(|x| x * x).sum::<f64>().sqrt();
    if len == 0.0 {
        return p;
    }
    let inv = len.recip();
    v.map(|x| (x * inv) as f32)
}

fn indexed<T: Copy + Into<u32> + Sync>(
    jobs: Jobs,
    points: &[[f32; 3]],
    indices: &[T],
    normals: &mut [[f32; 3]],
) -> Option<()> {
    let (triangles, rest) = indices.as_chunks::<3>();
    let ids = |t: [T; 3]| t.map(|i| i.into() as usize);
    if !rest.is_empty() || indices.iter().any(|&i| i.into() as usize >= points.len()) {
        return None;
    }
    // Bound scratch space. Sum faces in source order, rounding each write to
    // Float32 just like a BufferAttribute. Worker count cannot change the result.
    const BATCH: usize = 65536;
    let mut faces = vec![[0.0; 3]; triangles.len().min(BATCH)];
    for batch in triangles.chunks(BATCH) {
        let slice = &mut faces[..batch.len()];
        jobs.for_each(slice, |i, out| {
            let [a, b, c] = ids(batch[i]);
            *out = face(points[a], points[b], points[c]);
        });
        for (&tri, area) in batch.iter().zip(slice) {
            for id in ids(tri) {
                let n = &mut normals[id];
                for k in 0..3 {
                    n[k] = (f64::from(n[k]) + area[k]) as f32;
                }
            }
        }
    }
    jobs.for_each(normals, |_, p| *p = normalize(*p));
    Some(())
}

/// Area-weighted normals for a triangle mesh. Reject incomplete rows, incomplete
/// triangles and out-of-range indices before indexing any point.
pub fn vertex_normals(jobs: Jobs, xyz: &[f32], triangles: Triangles<'_>) -> Option<Vec<f32>> {
    let (points, rest) = xyz.as_chunks::<3>();
    if !rest.is_empty() {
        return None;
    }
    let mut out = vec![0.; xyz.len()];
    let (normals, _) = out.as_chunks_mut::<3>();
    match triangles {
        Triangles::U16(indices) => indexed(jobs, points, indices, normals)?,
        Triangles::U32(indices) => indexed(jobs, points, indices, normals)?,
        Triangles::Flat => {
            let (tris, rest) = normals.as_chunks_mut::<3>();
            if !rest.is_empty() {
                return None;
            }
            jobs.for_each(tris, |i, tri| {
                let k = i * 3;
                let v = face(points[k], points[k + 1], points[k + 2]);
                tri.fill(normalize(v.map(|a| a as f32)));
            });
        }
    }
    Some(out)
}

/// Axis-aligned bounds and an optional sphere centered on the box midpoint.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Bounds {
    pub min: [f64; 3],
    pub max: [f64; 3],
    pub radius: Option<f64>,
}

/// Skip the second pass unless a sphere is requested. Empty, partial or
/// non-finite inputs return None so the host may apply its own diagnostics.
pub fn bounds(jobs: Jobs, xyz: &[f32], sphere: bool) -> Option<Bounds> {
    let (points, rest) = xyz.as_chunks::<3>();
    if !rest.is_empty() || points.is_empty() {
        return None;
    }
    const TILE: usize = 8192;
    let tiles = points.len().div_ceil(TILE);
    let mut boxes = vec![([f32::INFINITY; 3], [f32::NEG_INFINITY; 3]); tiles];
    let chunk = |i: usize| &points[i * TILE..((i + 1) * TILE).min(points.len())];
    // Jobs' grain is expressed in rows, here each row is already a whole tile.
    let jobs = jobs.with_grain(1);
    jobs.for_each(&mut boxes, |i, (lo, hi)| {
        for p in chunk(i) {
            for k in 0..3 {
                if !p[k].is_finite() {
                    *lo = [f32::NEG_INFINITY; 3];
                    return;
                }
                lo[k] = lo[k].min(p[k]);
                hi[k] = hi[k].max(p[k]);
            }
        }
    });
    let (mut lo, mut hi) = boxes[0];
    for (a, b) in boxes {
        for k in 0..3 {
            lo[k] = lo[k].min(a[k]);
            hi[k] = hi[k].max(b[k]);
        }
    }
    if !lo[0].is_finite() {
        return None;
    }
    let min = lo.map(f64::from);
    let max = hi.map(f64::from);
    let radius = sphere.then(|| {
        let center: [f64; 3] = std::array::from_fn(|k| (min[k] + max[k]) * 0.5);
        let mut distances = vec![0.0f64; tiles];
        jobs.for_each(&mut distances, |i, r| {
            for p in chunk(i) {
                let mut sum = 0.;
                for k in 0..3 {
                    let d = f64::from(p[k]) - center[k];
                    sum += d * d;
                }
                *r = r.max(sum);
            }
        });
        distances.into_iter().fold(0., f64::max).sqrt()
    });
    Some(Bounds { min, max, radius })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn geometry_worker_parity() {
        let jobs = Jobs::new(4).with_grain(1);
        let p = [0., 0., 0., 2., 0., 0., 0., 1., 0., 0., 0., 1.];
        let compact = Triangles::U16(&[0, 1, 2, 0, 2, 3]);
        let wide = Triangles::U32(&[0, 1, 2, 0, 2, 3]);
        let result = vertex_normals(jobs, &p, compact).unwrap();
        assert_eq!(result, vertex_normals(Jobs::serial(), &p, wide).unwrap());
        assert_eq!(&result[..3], &[1. / 5f32.sqrt(), 0., 2. / 5f32.sqrt()]);
        assert_eq!(&result[3..6], &[0., 0., 1.]);
        assert_eq!(
            vertex_normals(jobs, &p[..9], Triangles::Flat).unwrap(),
            [0., 0., 1.].repeat(3)
        );
        assert_eq!(
            vertex_normals(jobs, &[0.; 9], Triangles::Flat).unwrap(),
            [0.; 9]
        );
        assert!(vertex_normals(jobs, &p, Triangles::Flat).is_none());
        assert!(vertex_normals(jobs, &p, Triangles::U32(&[0, 1, 4])).is_none());
        assert!(vertex_normals(jobs, &p, Triangles::U16(&[0, 1])).is_none());
        assert!(bounds(jobs, &[0., 0., f32::NAN], true).is_none());
        let grid = p.repeat(5000);
        let b = bounds(jobs, &grid, true).unwrap();
        assert_eq!(b, bounds(Jobs::serial(), &grid, true).unwrap());
        assert_eq!(b.radius, Some(1.5f64.sqrt()));
        assert_eq!(bounds(jobs, &grid, false).unwrap().radius, None);
    }
}
