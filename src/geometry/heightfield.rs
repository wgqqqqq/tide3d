//! Reproducible tiled, Y-up terrain independent of the GPU and host runtime.
use super::{Jobs, PrimitiveMesh, RoadProfile};

/// XZ grid starting at `origin`. Sampled tiles include a one-cell halo when
/// computing normals, so neighbors at the same resolution share their shading.
#[derive(Clone, Copy, Debug)]
pub struct Heightfield {
    pub size: [f64; 2],
    pub origin: [f64; 2],
    pub segments: u32,
    pub seed: u32,
    pub amplitude: f64,
    pub frequency: f64,
    pub octaves: u32,
}

impl Default for Heightfield {
    fn default() -> Self {
        Self {
            size: [64.; 2],
            origin: [0.; 2],
            segments: 64,
            seed: 0,
            amplitude: 8.,
            frequency: 0.03,
            octaves: 4,
        }
    }
}

fn noise(x: f64, z: f64, seed: u32) -> f64 {
    let smooth = |t: f64| t * t * (3. - 2. * t);
    let lerp = |a: f64, b: f64, t: f64| a + (b - a) * t;
    let tx = smooth(x - x.floor());
    let tz = smooth(z - z.floor());
    let x = x.floor() as i64 as u32;
    let z = z.floor() as i64 as u32;
    let hash = |i: u32, j: u32| {
        let h = i.wrapping_mul(0x8da6b343) ^ j.wrapping_mul(0xd8163841) ^ seed;
        let h = (h ^ (h >> 16)).wrapping_mul(0x7feb352d);
        let h = (h ^ (h >> 15)).wrapping_mul(0x846ca68b);
        f64::from(h ^ (h >> 16)) / 2147483648. - 1.
    };
    let row = |j| lerp(hash(x, j), hash(x.wrapping_add(1), j), tx);
    lerp(row(z), row(z.wrapping_add(1)), tz)
}

impl Heightfield {
    fn sample(&self, x: f64, z: f64) -> f32 {
        let mut sum = 0.;
        let mut weight = 1.;
        let mut total = 0.;
        let mut scale = self.frequency;
        for i in 0..self.octaves {
            sum += weight * noise(x * scale, z * scale, self.seed.wrapping_add(i));
            total += weight;
            weight *= 0.5;
            scale *= 2.;
        }
        (self.amplitude * sum / total) as f32
    }

    /// Generate geometry from deterministic fractal value noise or an existing
    /// row-major (segments + 1)² array of elevations. Supplied maps use one-sided
    /// differences at outer edges. Invalid dimensions or samples return None.
    pub fn mesh(&self, jobs: Jobs, heights: Option<&[f32]>) -> Option<PrimitiveMesh> {
        self.build(jobs, heights, None)
    }

    /// Project the same indexed road profile onto one or more adjacent tiles
    /// before deriving vertex normals. Caller-owned heights are never modified.
    pub fn mesh_with_road(
        &self,
        jobs: Jobs,
        heights: Option<&[f32]>,
        road: &RoadProfile,
    ) -> Option<PrimitiveMesh> {
        self.build(jobs, heights, Some(road))
    }

    fn build(
        &self,
        jobs: Jobs,
        heights: Option<&[f32]>,
        road: Option<&RoadProfile>,
    ) -> Option<PrimitiveMesh> {
        let n = self.segments as usize;
        if !(1..=1023).contains(&n)
            || !(1..=12).contains(&self.octaves)
            || !self.size.iter().all(|&v| (1e-6..=1e9).contains(&v))
            || !self.origin.iter().all(|v| v.abs() <= 1e9)
            || !(0.0..=1e9).contains(&self.amplitude)
            || !(0.0..=1024.).contains(&self.frequency)
        {
            return None;
        }
        let side = n + 1;
        let count = side * side;
        let [width, depth] = self.size;
        let [x0, z0] = self.origin;
        let dx = width / n as f64;
        let dz = depth / n as f64;
        let halo = usize::from(heights.is_none());
        let stride = side + 2 * halo;
        if heights.is_some_and(|h| h.len() != count || !h.iter().all(|v| v.is_finite())) {
            return None;
        }
        let mut generated;
        let map = if let (Some(h), None) = (heights, road) {
            h
        } else {
            generated = vec![0.; stride * stride];
            jobs.for_each(&mut generated, |i, out| {
                let x = x0 + ((i % stride) as f64 - halo as f64) / n as f64 * width;
                let z = z0 + ((i / stride) as f64 - halo as f64) / n as f64 * depth;
                let y = heights.map_or_else(|| self.sample(x, z), |h| h[i]);
                *out = road.map_or(y, |profile| profile.elevation(x, z, y));
            });
            &generated
        };
        let mut positions = Vec::with_capacity(3 * count);
        let mut normals = Vec::with_capacity(3 * count);
        let mut uvs = Vec::with_capacity(2 * count);
        let mut indices = Vec::with_capacity(6 * n * n);
        let height = |k| f64::from(map[k]);
        for z in 0..side {
            let v = z as f64 / n as f64;
            for x in 0..side {
                let u = x as f64 / n as f64;
                let i = (z + halo) * stride + x + halo;
                let left = usize::from(x + halo > 0);
                let right = usize::from(x < n + halo);
                let back = usize::from(z + halo > 0);
                let front = usize::from(z < n + halo);
                let nx = (height(i - left) - height(i + right)) / ((left + right) as f64 * dx);
                let nz = (height(i - back * stride) - height(i + front * stride))
                    / ((back + front) as f64 * dz);
                let inv = (nx * nx + 1. + nz * nz).sqrt().recip();
                positions.extend([(x0 + u * width) as f32, map[i], (z0 + v * depth) as f32]);
                normals.extend([(nx * inv) as f32, inv as f32, (nz * inv) as f32]);
                uvs.extend([u as f32, (1. - v) as f32]);
                if x < n && z < n {
                    let a = (z * side + x) as u32;
                    let b = a + side as u32;
                    indices.extend([a, b, a + 1, b, b + 1, a + 1]);
                }
            }
        }
        Some(PrimitiveMesh {
            positions,
            normals,
            uvs,
            indices,
            groups: Vec::new(),
        })
    }
}

#[test]
fn geometry_heightfield_tiles_and_authored_grid() {
    let serial = Jobs::serial();
    let mut cfg = Heightfield {
        origin: [-64., -14.],
        seed: 7,
        ..Default::default()
    };
    let a = cfg.mesh(serial, None).unwrap();
    let parallel = cfg.mesh(Jobs::new(4).with_grain(16), None).unwrap();
    assert_eq!(a.positions, parallel.positions);
    assert_eq!(a.normals, parallel.normals);
    cfg.origin[0] += 64.;
    let b = cfg.mesh(serial, None).unwrap();
    for z in 0..65 {
        let j = 3 * z * 65;
        let i = j + 3 * 64;
        assert_eq!(a.positions[i..i + 3], b.positions[j..j + 3]);
        assert_eq!(a.normals[i..i + 3], b.normals[j..j + 3]);
    }
    cfg.segments = 1;
    cfg.size = [2., 4.];
    let ramp = cfg.mesh(serial, Some(&[0., 2., 0., 2.])).unwrap();
    assert_eq!(ramp.indices, [0, 2, 1, 2, 3, 1]);
    assert!(
        ramp.normals
            .as_chunks::<3>()
            .0
            .iter()
            .all(|p| p[0] == -p[1] && p[1] > 0. && p[2] == 0.)
    );
    assert!(cfg.mesh(serial, Some(&[0.; 3])).is_none());
    assert!(cfg.mesh(serial, Some(&[f32::NAN; 4])).is_none());
    cfg.segments = u32::MAX;
    assert!(cfg.mesh(serial, None).is_none());
}

#[test]
fn geometry_road_tiles_share_normals_between_jobs() {
    let road = RoadProfile::new(&[-64., 4., 0., 64., 13., 64.], 3., 4.).unwrap();
    let mut tile = Heightfield {
        origin: [-64., 0.],
        ..Default::default()
    };
    let a = tile.mesh_with_road(Jobs::serial(), None, &road).unwrap();
    let b = tile
        .mesh_with_road(Jobs::new(4).with_grain(16), None, &road)
        .unwrap();
    assert_eq!(a.positions, b.positions);
    assert_eq!(a.normals, b.normals);
    tile.origin[0] = 0.;
    let c = tile.mesh_with_road(Jobs::serial(), None, &road).unwrap();
    for z in 0..65 {
        let i = 3 * (z * 65 + 64);
        let j = 3 * z * 65;
        assert_eq!(a.positions[i..i + 3], c.positions[j..j + 3]);
        assert_eq!(a.normals[i..i + 3], c.normals[j..j + 3]);
    }
}
