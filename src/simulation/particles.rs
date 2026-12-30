//! Bulk preparation of ballistic particles and their render transforms.
//! No renderer, script runtime or persistent duplicate of caller state.
#[derive(Clone, Copy, Debug)]
pub struct ParticleStep {
    pub gravity: f64,
    pub lifetime: f64,
    /// Initial width and depth.
    pub size: f64,
    /// Ratio of height to width.
    pub stretch: f64,
}

impl ParticleStep {
    /// Integrate XYZ, velocity XYZ and age. The live prefix is compacted in
    /// reverse order by moving the last surviving row into each vacated slot.
    /// Return (live count, written transform prefix). An expired suffix
    /// keeps its old matrices, just like a series of individual setMatrixAt.
    pub fn prepare(
        self,
        dt: f64,
        particles: &mut [[f32; 7]],
        transforms: &mut [[f32; 16]],
    ) -> Result<(usize, usize), &'static str> {
        if transforms.len() < particles.len()
            || ![dt, self.gravity, self.lifetime, self.size, self.stretch]
                .into_iter()
                .all(f64::is_finite)
            || dt <= 0.
            || self.lifetime <= 0.
            || self.size <= 0.
            || self.stretch <= 0.
        {
            return Err("Invalid particle step or output capacity");
        }
        let mut live = particles.len();
        let mut written = live;
        for i in (0..live).rev() {
            // Keep each intermediate in f64 until the same Float32 store as
            // in the script path. Rounded age determines lifetime boundaries.
            let p = &mut particles[i];
            p[6] = (p[6] as f64 + dt) as f32;
            if p[6] as f64 >= self.lifetime {
                live -= 1;
                if i == live {
                    written = i;
                    continue;
                }
                particles[i] = particles[live];
            } else {
                p[0] = (p[0] as f64 + dt * p[3] as f64) as f32;
                p[1] = (p[1] as f64 + dt * (p[4] as f64 + 0.5 * dt * self.gravity)) as f32;
                p[2] = (p[2] as f64 + dt * p[5] as f64) as f32;
                p[4] = (p[4] as f64 + dt * self.gravity) as f32;
            }
            let [x, y, z, _, _, _, age] = particles[i];
            let size = self.size * (1. - age as f64 / self.lifetime);
            let s = size as f32;
            let h = (self.stretch * size) as f32;
            transforms[i] = [s, 0., 0., 0., 0., h, 0., 0., 0., 0., s, 0., x, y, z, 1.];
        }
        Ok((live, written))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compact_once_and_keep_unwritten_instances_intact() {
        let params = ParticleStep {
            gravity: -4.,
            lifetime: 1.,
            size: 2.,
            stretch: 3.,
        };
        let mut rows = [
            [0., 0., 0., 0., 0., 0., 0.5],
            [1., 2., 3., 4., 5., 6., 0.],
            [7., 0., 0., 0., 0., 0., 0.75],
        ];
        let mut output = [[9.; 16]; 3];
        let initial = rows;
        assert!(params.prepare(0.5, &mut rows, &mut output[..2]).is_err());
        assert_eq!(rows, initial);
        assert_eq!(params.prepare(0.5, &mut rows, &mut output), Ok((1, 2)));
        assert_eq!(rows[0], [3., 4., 6., 4., 3., 6., 0.5]);
        assert_eq!(output[0], output[1]);
        assert_eq!(output[0][5], 3.);
        assert_eq!(&output[0][12..], &[3., 4., 6., 1.]);
        assert_eq!(output[2], [9.; 16]);
        assert_eq!(params.prepare(0.5, &mut rows[..1], &mut output), Ok((0, 0)));
    }
}
