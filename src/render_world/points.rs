//! Expand point sprites directly into interleaved mesh vertices in camera space.
use crate::transform_tree::Matrix;

pub struct PointView {
    pub model_view: Matrix,
    pub uv: [f64; 9],
    pub near: f64,
    pub far: f64,
    pub focal_y: f64,
    pub height: f64,
    pub size: f64,
    pub perspective: bool,
    pub attenuate: bool,
    pub flip_y: bool,
}

impl PointView {
    /// Produce XYZ, normal and UV lanes plus two triangles per retained point.
    pub fn expand(&self, positions: &[f32]) -> Option<(Vec<f32>, Vec<u32>)> {
        let (xyz, tail) = positions.as_chunks::<3>();
        if !tail.is_empty() || xyz.len() > 1_048_576 || self.height <= 0. || self.focal_y == 0. {
            return None;
        }
        let m = &self.model_view;
        let uv = &self.uv;
        let mut data = Vec::with_capacity(32 * xyz.len());
        let mut indices = Vec::with_capacity(6 * xyz.len());
        for p in xyz {
            let [x, y, z] = p.map(f64::from);
            let dot = |i: usize| m[i] * x + m[i + 4] * y + m[i + 8] * z + m[i + 12];
            let inv = 1. / dot(3);
            let depth = -dot(2) * inv;
            if depth < self.near || depth > self.far {
                continue;
            }
            let x = dot(0) * inv;
            let y = dot(1) * inv;
            // Match the JS path: clamp after attenuation, in physical pixels.
            let pixel = if self.perspective { depth } else { 1. } / (self.height * self.focal_y);
            let radius = if self.perspective && self.attenuate {
                self.size * 0.5 / self.focal_y
            } else {
                self.size * pixel
            }
            .max(pixel);
            let k = (data.len() / 8) as u32;
            for (dx, dy, u, v) in [
                (-radius, -radius, 0., 0.),
                (radius, -radius, 1., 0.),
                (radius, radius, 1., 1.),
                (-radius, radius, 0., 1.),
            ] {
                let tu = uv[0] * u + uv[3] * v + uv[6];
                let tv = uv[1] * u + uv[4] * v + uv[7];
                let tv = if self.flip_y { 1. - tv } else { tv };
                data.extend([
                    (x + dx) as f32,
                    (y + dy) as f32,
                    (-depth) as f32,
                    0.,
                    0.,
                    1.,
                    tu as f32,
                    tv as f32,
                ]);
            }
            indices.extend([k, k + 1, k + 2, k, k + 2, k + 3]);
        }
        Some((data, indices))
    }
}

#[test]
fn quads_keep_orthographic_and_perspective_size_and_clip() {
    let mut view = PointView {
        model_view: [
            1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1., 0., 3., 4., 0., 1.,
        ],
        uv: [1., 0., 0., 0., 1., 0., 0.25, 0.5, 1.],
        near: 1.,
        far: 10.,
        focal_y: 2.,
        height: 10.,
        size: 4.,
        perspective: true,
        attenuate: true,
        flip_y: true,
    };
    let (v, i) = view
        .expand(&[0., 0., 0., 1., 2., -5., 0., 0., -11.])
        .unwrap();
    assert_eq!(i, [0, 1, 2, 0, 2, 3]);
    assert_eq!(&v[..8], &[3., 5., -5., 0., 0., 1., 0.25, 0.5]);
    assert_eq!(&v[16..24], &[5., 7., -5., 0., 0., 1., 1.25, -0.5]);
    view.size = 0.25;
    assert_eq!(view.expand(&[0., 0., -10.]).unwrap().0[0], 2.5);
    view.attenuate = false;
    assert_eq!(view.expand(&[0., 0., -10.]).unwrap().0[0], 2.5);
    view.size = 4.;
    assert_eq!(view.expand(&[0., 0., -10.]).unwrap().0[0], 1.);
    view.perspective = false;
    assert_eq!(view.expand(&[0., 0., -10.]).unwrap().0[0], 2.8);
    assert!(view.expand(&[0., 0.]).is_none());
}
