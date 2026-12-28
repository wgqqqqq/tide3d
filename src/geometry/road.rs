//! Spatially indexed polyline profiles shared by neighboring heightfield tiles.
#[derive(Clone, Copy)]
struct Segment {
    start: [f64; 3],
    delta: [f64; 3],
    index: usize,
}

struct Node {
    lo: [f64; 2],
    hi: [f64; 2],
    // A leaf references a contiguous subset of the segment array. For a
    // branch, 'end' is the next node to visit if the whole subtree is rejected.
    range: std::ops::Range<usize>,
    end: usize,
}

fn build(nodes: &mut Vec<Node>, edges: &mut [Segment], offset: usize) {
    let mut lo = [f64::INFINITY; 2];
    let mut hi = [f64::NEG_INFINITY; 2];
    for seg in edges.iter() {
        for (k, axis) in [0, 2].into_iter().enumerate() {
            let a = seg.start[axis];
            let b = a + seg.delta[axis];
            lo[k] = lo[k].min(a).min(b);
            hi[k] = hi[k].max(a).max(b);
        }
    }
    let slot = nodes.len();
    let branch = edges.len() > 8;
    nodes.push(Node {
        lo,
        hi,
        range: if branch {
            0..0
        } else {
            offset..offset + edges.len()
        },
        end: slot + 1,
    });
    if branch {
        let axis = if hi[0] - lo[0] > hi[1] - lo[1] { 0 } else { 2 };
        let mid = edges.len() / 2;
        let center = |s: &Segment| s.start[axis] + 0.5 * s.delta[axis];
        edges.select_nth_unstable_by(mid, |a, b| center(a).total_cmp(&center(b)));
        let (a, b) = edges.split_at_mut(mid);
        build(nodes, a, offset);
        build(nodes, b, offset + mid);
        nodes[slot].end = nodes.len();
    }
}

/// A stationary road or trail specified by packed X,Y,Z points. Width is
/// the full road width. The shoulder blends back into the original terrain.
pub struct RoadProfile {
    segments: Vec<Segment>,
    nodes: Vec<Node>,
    half: f64,
    shoulder: f64,
}

impl RoadProfile {
    /// Accept at most 65,536 segments. Repeated XZ points have no horizontal
    /// extent and are skipped. At least one valid segment is required.
    pub fn new(points: &[f32], width: f64, shoulder: f64) -> Option<Self> {
        let (xyz, tail) = points.as_chunks::<3>();
        if !tail.is_empty()
            || !(2..=65537).contains(&xyz.len())
            || !(1e-6..=1e9).contains(&width)
            || !(0.0..=1e9).contains(&shoulder)
            || points.iter().any(|v| !v.is_finite() || v.abs() > 1e9)
        {
            return None;
        }
        let segments: Vec<_> = xyz
            .windows(2)
            .enumerate()
            .filter_map(|(index, pair)| {
                let start = pair[0].map(f64::from);
                let delta = std::array::from_fn(|i| f64::from(pair[1][i]) - start[i]);
                (delta[0] != 0. || delta[2] != 0.).then_some(Segment {
                    start,
                    delta,
                    index,
                })
            })
            .collect();
        if segments.is_empty() {
            return None;
        }
        let mut profile = Self {
            segments,
            nodes: Vec::new(),
            half: 0.5 * width,
            shoulder,
        };
        build(&mut profile.nodes, &mut profile.segments, 0);
        Some(profile)
    }

    /// Evaluate the nearest segment inside the road and shoulder. Ties choose
    /// the earliest input segment regardless of spatial partition or threads.
    pub fn elevation(&self, x: f64, z: f64, base: f32) -> f32 {
        let mut best = (self.half + self.shoulder).powi(2);
        let mut selected = usize::MAX;
        let mut y = f64::from(base);
        let mut at = 0;
        while let Some(node) = self.nodes.get(at) {
            let dx = (node.lo[0] - x).max(x - node.hi[0]).max(0.);
            let dz = (node.lo[1] - z).max(z - node.hi[1]).max(0.);
            if dx * dx + dz * dz > best {
                at = node.end;
                continue;
            }
            at += 1;
            for s in &self.segments[node.range.clone()] {
                let [sx, sy, sz] = s.start;
                let [dx, dy, dz] = s.delta;
                let (u, v) = (x - sx, z - sz);
                let t = ((u * dx + v * dz) / (dx * dx + dz * dz)).clamp(0., 1.);
                let (rx, rz) = (u - t * dx, v - t * dz);
                let dist = rx * rx + rz * rz;
                if dist < best || (dist == best && s.index < selected) {
                    best = dist;
                    selected = s.index;
                    y = sy + t * dy;
                }
            }
        }
        if selected == usize::MAX {
            return base;
        }
        if best <= self.half * self.half {
            return y as f32;
        }
        let t = ((best.sqrt() - self.half) / self.shoulder).min(1.);
        (y + (f64::from(base) - y) * t * t * (3. - 2. * t)) as f32
    }
}

#[test]
fn geometry_road_crossing_and_shoulders() {
    let road = RoadProfile::new(
        &[
            -5., 0., 0., 5., 10., 0., 5., 40., 0., 0., 80., -5., 0., 80., 5.,
        ],
        2.,
        2.,
    )
    .unwrap();
    assert_eq!(road.elevation(0., 0., -2.), 5.);
    assert_eq!(road.elevation(0., 2., -2.), 80.);
    assert_eq!(road.elevation(-2., 1., -2.), 3.);
    assert_eq!(road.elevation(-3., 2., -2.), 0.);
    assert_eq!(road.elevation(-3., 3., -2.), -2.);
    assert_eq!(road.elevation(-6., 0., -2.), 0.);
    assert!(RoadProfile::new(&[0.; 6], 1., 0.).is_none());
    assert!(RoadProfile::new(&[0.; 7], 1., 0.).is_none());
    assert!(RoadProfile::new(&[f32::NAN; 6], 1., 0.).is_none());
}

#[test]
fn geometry_road_index_matches_projection() {
    let points: Vec<f32> = (0..2049)
        .flat_map(|i| [i as f32, i as f32 * 0.5, 0.])
        .collect();
    let profile = RoadProfile::new(&points, 4., 2.).unwrap();
    for i in -8..8210 {
        let x = i as f64 / 4.;
        let expected = if (-2.0..=2050.).contains(&x) {
            (x.clamp(0., 2048.) * 0.5) as f32
        } else {
            continue;
        };
        assert_eq!(profile.elevation(x, 0., -1.), expected);
    }
}
