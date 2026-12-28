use super::Jobs;

/// Column-major matrix for a packed position or normal stream. For normals
/// callers supply the inverse transpose, matching BufferGeometry.applyMatrix4.
#[derive(Clone, Copy)]
pub enum AttributeTransform {
    Position([f64; 16]),
    Normal([f64; 9]),
}

impl AttributeTransform {
    /// Apply a whole stream. Only round when writing the destination.
    pub fn apply(self, jobs: Jobs, xyz: &[f32]) -> Option<Vec<f32>> {
        let (points, tail) = xyz.as_chunks::<3>();
        if !tail.is_empty() {
            return None;
        }
        let mut out = vec![[0.; 3]; points.len()];
        jobs.for_each(&mut out, |i, row| {
            let [x, y, z] = points[i].map(f64::from);
            *row = match self {
                Self::Position(m) => {
                    let w = 1. / (m[3] * x + m[7] * y + m[11] * z + m[15]);
                    std::array::from_fn(|k| {
                        ((m[k] * x + m[k + 4] * y + m[k + 8] * z + m[k + 12]) * w) as f32
                    })
                }
                Self::Normal(m) => {
                    let a: [f64; 3] =
                        std::array::from_fn(|k| m[k] * x + m[k + 3] * y + m[k + 6] * z);
                    let len = (a[0] * a[0] + a[1] * a[1] + a[2] * a[2]).sqrt();
                    let inv = if len == 0. || len.is_nan() {
                        1.
                    } else {
                        len.recip()
                    };
                    a.map(|v| (v * inv) as f32)
                }
            }
        });
        Some(out.into_flattened())
    }
}

#[test]
fn geometry_attribute_transforms() {
    let pos = AttributeTransform::Position([
        1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1., 1., 5., 4., -1., 1.,
    ]);
    let jobs = Jobs::serial();
    assert_eq!(pos.apply(jobs, &[1., 2., 1.]).unwrap(), [3., 3., 0.]);
    assert!(pos.apply(jobs, &[0.; 4]).is_none());
    let norm = AttributeTransform::Normal([1., 0., 0., 0., 2., 0., 0., 0., 1.]);
    assert_eq!(
        norm.apply(jobs, &[3., 2., 0., 0., 0., 0.]).unwrap(),
        [0.6, 0.8, 0., 0., 0., 0.]
    );
}
