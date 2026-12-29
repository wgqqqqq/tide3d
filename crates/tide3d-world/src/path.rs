//! Evenly spaced samples of a closed 3D path. The local forward axis is -Z.
//! Distances are measured in the author's coordinate system, not in sample indices.
#[derive(Clone, Debug)]
pub struct SampledPath {
    length: f64,
    tangent_step: f64,
    points: Vec<[f64; 3]>,
}

impl SampledPath {
    /// XYZ triples at s = i * length / count. Omit the repeated final point.
    pub fn new(length: f64, tangent_step: f64, xyz: &[f64]) -> Result<Self, &'static str> {
        if !(length.is_finite()
            && length > 0.0
            && tangent_step > 0.0
            && tangent_step < length / 2.0)
            || !(9..=3 * 65536).contains(&xyz.len())
            || !xyz.len().is_multiple_of(3)
            || !xyz.iter().all(|x| x.is_finite() && x.abs() < 1e30)
        {
            return Err("Invalid closed path samples or tangent step");
        }
        Ok(Self {
            length,
            tangent_step,
            points: xyz.as_chunks::<3>().0.to_vec(),
        })
    }
    pub fn center(&self, s: f64) -> [f64; 3] {
        let n = self.points.len();
        let u = s.rem_euclid(self.length) / self.length * n as f64;
        let i = (u as usize) % n;
        let a = self.points[i];
        let b = self.points[(i + 1) % n];
        std::array::from_fn(|k| a[k] + (b[k] - a[k]) * u.fract())
    }

    /// Column major, world up, with transverse offset in metres.
    pub fn matrix(&self, s: f64, x: f64) -> Result<[f32; 16], &'static str> {
        if !s.is_finite() || !x.is_finite() || x.abs() > 1e30 {
            return Err("Invalid path position");
        }
        let s = s.rem_euclid(self.length);
        let p = self.center(s);
        let a = self.center(s - self.tangent_step);
        let b = self.center(s + self.tangent_step);
        let [dx, dy, dz]: [f64; 3] = std::array::from_fn(|i| b[i] - a[i]);
        let h = dx.hypot(dz);
        let n = h.hypot(dy);
        if h <= 1e-12 || !n.is_finite() {
            return Err("Degenerate or vertical path tangent");
        }
        let (rx, rz) = (-dz / h, dx / h);
        Ok([
            rx,
            0.,
            rz,
            0.,
            -dy / n * rz,
            h / n,
            dy / n * rx,
            0.,
            -dx / n,
            -dy / n,
            -dz / n,
            0.,
            p[0] + rx * x,
            p[1],
            p[2] + rz * x,
            1.,
        ]
        .map(|v| v as f32))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn facing_slope_and_wrapped_coordinates() {
        let path = SampledPath::new(
            40.,
            0.5,
            &[0., 0., 0., 0., 5., -10., 10., 5., -10., 10., 0., 0.],
        )
        .unwrap();
        let m = path.matrix(5., 2.).unwrap();
        assert_eq!(&m[12..], &[2., 2.5, -5., 1.]);
        assert_eq!(m, path.matrix(-35., 2.).unwrap());
        assert_eq!(m, path.matrix(85., 2.).unwrap());
        assert!(m[9] < 0. && m[6] > 0.);
        for i in [0, 4, 8] {
            for j in [0, 4, 8] {
                let dot: f32 = (0..3).map(|k| m[i + k] * m[j + k]).sum();
                assert!((dot - if i == j { 1. } else { 0. }).abs() < 1e-6);
            }
        }
        assert!(
            SampledPath::new(4., 1., &[0.; 9])
                .unwrap()
                .matrix(1., 0.)
                .is_err()
        );
        assert!(SampledPath::new(4., 1., &[0.; 10]).is_err());
    }
}
