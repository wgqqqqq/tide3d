//! Immutable, double-precision point queries in a plane. Distance is measured
//! at samples, as distinct from RoadProfile's projection onto line segments.
use crate::world::Jobs;

#[derive(Clone, Copy)]
struct Point {
    xy: [f64; 2],
    id: u32,
}

/// A balanced 2D k-d tree. Original offsets survive partitioning. Queries can
/// run concurrently and never borrow or mutate the caller's source buffer.
pub struct PointIndex2D {
    points: Vec<Point>,
}

const LIMIT: usize = 1 << 20;

fn valid(rows: &[[f64; 2]]) -> bool {
    rows.len() <= LIMIT && rows.iter().flatten().all(|n| n.abs() <= 1e9)
}

fn partition(rows: &mut [Point], axis: usize) {
    if rows.len() <= 1 {
        return;
    }
    let (a, _, b) =
        rows.select_nth_unstable_by(rows.len() / 2, |a, b| a.xy[axis].total_cmp(&b.xy[axis]));
    partition(a, 1 - axis);
    partition(b, 1 - axis);
}

// The visitor can reduce the search radius. Compare rounded distances (rather
// than their squares) so exact ties agree with Number and Math.sqrt in JS.
fn search(
    rows: &[Point],
    axis: usize,
    xy: [f64; 2],
    radius: &mut f64,
    visit: &mut impl FnMut(u32, f64, &mut f64),
) {
    if rows.is_empty() {
        return;
    }
    let (a, tail) = rows.split_at(rows.len() / 2);
    let (point, b) = tail.split_first().unwrap();
    let dx = point.xy[0] - xy[0];
    let dy = point.xy[1] - xy[1];
    let distance = (dx * dx + dy * dy).sqrt();
    if distance <= *radius {
        visit(point.id, distance, radius);
    }
    let gap = point.xy[axis] - xy[axis];
    let (near, far) = if gap >= 0. { (a, b) } else { (b, a) };
    search(near, 1 - axis, xy, radius, visit);
    if (gap * gap).sqrt() <= *radius {
        search(far, 1 - axis, xy, radius, visit);
    }
}

impl PointIndex2D {
    /// Read 1 to 1,048,576 packed XY pairs. Absolute coordinates are bounded
    /// by 1e9, including for query positions.
    pub fn new(values: &[f64]) -> Option<Self> {
        let (rows, tail) = values.as_chunks::<2>();
        if !tail.is_empty() || rows.is_empty() || !valid(rows) {
            return None;
        }
        let mut points: Vec<_> = rows
            .iter()
            .enumerate()
            .map(|(i, &xy)| Point { xy, id: i as u32 })
            .collect();
        partition(&mut points, 0);
        Some(Self { points })
    }

    fn closest(&self, xy: [f64; 2]) -> u32 {
        let mut best = u32::MAX;
        let mut radius = f64::INFINITY;
        search(&self.points, 0, xy, &mut radius, &mut |id, d, limit| {
            if d < *limit || id < best {
                *limit = d;
                best = id;
            }
        });
        best
    }

    /// Return the nearest input point's zero-based index. In a tie the first
    /// point in input order wins.
    pub fn nearest(&self, x: f64, y: f64) -> Option<u32> {
        valid(&[[x, y]]).then(|| self.closest([x, y]))
    }

    /// Resolve up to 1,048,576 packed queries with one job dispatch.
    pub fn nearest_batch(&self, jobs: Jobs, xy: &[f64]) -> Option<Vec<u32>> {
        let (rows, tail) = xy.as_chunks::<2>();
        if !tail.is_empty() || !valid(rows) {
            return None;
        }
        let mut ids = vec![0; rows.len()];
        jobs.for_each(&mut ids, |i, id| *id = self.closest(rows[i]));
        Some(ids)
    }

    /// Return all input indices within the inclusive radius, in input order.
    pub fn within(&self, x: f64, y: f64, mut radius: f64) -> Option<Vec<u32>> {
        if !valid(&[[x, y]]) || !radius.is_finite() || radius < 0. {
            return None;
        }
        let mut ids = Vec::new();
        search(&self.points, 0, [x, y], &mut radius, &mut |id, _, _| {
            ids.push(id)
        });
        ids.sort_unstable();
        Some(ids)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn geometry_point_index_ties_and_invalid_data() {
        let index = PointIndex2D::new(&[1., 0., 0., 1., 1., 0., -1., 0.]).unwrap();
        assert_eq!(index.nearest(0., 0.), Some(0));
        assert_eq!(index.within(0., 0., 1.).unwrap(), [0, 1, 2, 3]);
        assert_eq!(index.within(1., 0., 0.).unwrap(), [0, 2]);
        assert!(index.within(0., 0., -1.).is_none());
        assert!(index.nearest(f64::NAN, 0.).is_none());
        assert!(index.nearest_batch(Jobs::new(1), &[1.]).is_none());
        for invalid in [&[][..], &[0.], &[0., f64::INFINITY], &[1e10, 0.]] {
            assert!(PointIndex2D::new(invalid).is_none());
        }
    }

    #[test]
    fn geometry_point_index_matches_exhaustive() {
        let points: Vec<_> = (0..513)
            .flat_map(|i| [(i * 17 % 79) as f64 - 40., (i * 31 % 47) as f64 - 20.])
            .collect();
        let queries: Vec<_> = (0..350)
            .flat_map(|i| [f64::from(i) - 90., f64::from(i % 13) * 0.7])
            .collect();
        let index = PointIndex2D::new(&points).unwrap();
        let batch = index
            .nearest_batch(Jobs::new(4).with_grain(32), &queries)
            .unwrap();
        for (q, id) in queries.as_chunks::<2>().0.iter().zip(batch) {
            let distance = |p: &[f64]| ((p[0] - q[0]).powi(2) + (p[1] - q[1]).powi(2)).sqrt();
            let mut best = (f64::INFINITY, 0);
            let mut within = Vec::new();
            for (j, p) in points.as_chunks::<2>().0.iter().enumerate() {
                let d = distance(p);
                if d < best.0 {
                    best = (d, j as u32);
                }
                if d <= 17.5 {
                    within.push(j as u32);
                }
            }
            assert_eq!(id, best.1);
            assert_eq!(index.within(q[0], q[1], 17.5).unwrap(), within);
        }
    }
}
