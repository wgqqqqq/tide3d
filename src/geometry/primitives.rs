//! Indexed procedural primitives. Calculations stay in f64 until the final
//! attribute write, matching the three.js Float32BufferAttribute boundary.
use std::f64::consts::PI;

/// Dense vertex attributes with an explicit triangle list and optional material
/// groups. Each group contains [first index, index count, material slot].
#[derive(Debug)]
pub struct PrimitiveMesh {
    pub positions: Vec<f32>,
    pub normals: Vec<f32>,
    pub uvs: Vec<f32>,
    pub indices: Vec<u32>,
    pub groups: Vec<[u32; 3]>,
}

fn unit(p: [f64; 3]) -> [f64; 3] {
    let length = p.into_iter().map(|x| x * x).sum::<f64>().sqrt();
    if length == 0. {
        return p;
    }
    p.map(|x| x * length.recip())
}

// Bound allocations before multiplying dimensions, including on 32-bit hosts.
const LIMIT: u32 = 1 << 20;
fn grid([x, y]: [u32; 2]) -> Option<u32> {
    if x == 0 || y == 0 || x > LIMIT || y > LIMIT {
        return None;
    }
    (x + 1).checked_mul(y + 1).filter(|&v| v <= LIMIT)
}

impl PrimitiveMesh {
    fn new(vertices: u32) -> Option<Self> {
        if vertices > LIMIT {
            return None;
        }
        let count = vertices as usize;
        Some(Self {
            positions: Vec::with_capacity(count * 3),
            normals: Vec::with_capacity(count * 3),
            uvs: Vec::with_capacity(count * 2),
            indices: Vec::with_capacity(count * 6),
            groups: Vec::new(),
        })
    }
    fn count(&self) -> u32 {
        (self.positions.len() / 3) as u32
    }
    fn point(&mut self, p: [f64; 3], n: [f64; 3], uv: [f64; 2]) {
        self.positions.extend(p.map(|x| x as f32));
        self.normals.extend(n.map(|x| x as f32));
        self.uvs.extend(uv.map(|x| x as f32));
    }
    fn group(&mut self, slot: u32) {
        let start = self.groups.last().map_or(0, |g| g[0] + g[1]);
        self.groups
            .push([start, self.indices.len() as u32 - start, slot]);
    }
    fn face(
        &mut self,
        size: [f64; 3],
        segments: [u32; 3],
        axes: [usize; 3],
        signs: [f64; 3],
        normal: f64,
    ) {
        let [u, v, w] = axes;
        let x = segments[u];
        let y = segments[v];
        let corner = self.count();
        let mut p = [0.; 3];
        let mut n = [0.; 3];
        p[w] = size[w] * signs[2] * 0.5;
        n[w] = normal;
        for j in 0..=y {
            p[v] = (j as f64 * (size[v] / y as f64) - size[v] * 0.5) * signs[1];
            for i in 0..=x {
                p[u] = (i as f64 * (size[u] / x as f64) - size[u] * 0.5) * signs[0];
                self.point(p, n, [i as f64 / x as f64, 1. - j as f64 / y as f64]);
                if i < x && j < y {
                    let a = corner + j * (x + 1) + i;
                    let b = a + x + 1;
                    self.indices.extend([a, b, a + 1, b, b + 1, a + 1]);
                }
            }
        }
    }

    /// XY plane centered at the origin, facing +Z. Generators return None for
    /// invalid dimensions or more than 1,048,576 vertices.
    pub fn plane([w, h]: [f64; 2], [x, y]: [u32; 2]) -> Option<Self> {
        if !w.is_finite() || !h.is_finite() {
            return None;
        }
        let mut mesh = Self::new(grid([x, y])?)?;
        mesh.face([w, h, 0.], [x, y, 1], [0, 1, 2], [1., -1., 1.], 1.);
        Some(mesh)
    }

    /// Box with independent subdivisions and a material group per face.
    pub fn cuboid(size: [f64; 3], segments: [u32; 3]) -> Option<Self> {
        if !size.into_iter().all(f64::is_finite) {
            return None;
        }
        let [x, y, z] = segments;
        let mut mesh = Self::new(2 * (grid([x, y])? + grid([z, y])? + grid([x, z])?))?;
        for (slot, (axes, signs)) in [
            ([2, 1, 0], [-1., -1., 1.]),
            ([2, 1, 0], [1., -1., -1.]),
            ([0, 2, 1], [1., 1., 1.]),
            ([0, 2, 1], [1., -1., -1.]),
            ([0, 1, 2], [1., -1., 1.]),
            ([0, 1, 2], [-1., -1., -1.]),
        ]
        .into_iter()
        .enumerate()
        {
            let normal = if size[axes[2]] * signs[2] > 0. {
                1.
            } else {
                -1.
            };
            mesh.face(size, segments, axes, signs, normal);
            mesh.group(slot as u32);
        }
        Some(mesh)
    }

    /// UV sphere. Angles are [start, sweep] in radians.
    pub fn sphere(radius: f64, [x, y]: [u32; 2], phi: [f64; 2], theta: [f64; 2]) -> Option<Self> {
        if !radius.is_finite() || !phi.into_iter().chain(theta).all(f64::is_finite) {
            return None;
        }
        let x = x.max(3);
        let y = y.max(2);
        let mut mesh = Self::new(grid([x, y])?)?;
        let end = (theta[0] + theta[1]).min(PI);
        for j in 0..=y {
            let v = j as f64 / y as f64;
            let h = radius * (theta[0] + v * theta[1]).cos();
            let r = (radius * radius - h * h).sqrt();
            let offset = if j == 0 && theta[0] == 0. {
                0.5 / x as f64
            } else if j == y && end == PI {
                -0.5 / x as f64
            } else {
                0.
            };
            for i in 0..=x {
                let u = i as f64 / x as f64;
                let (s, c) = (phi[0] + u * phi[1]).sin_cos();
                let p = [-r * c, h, r * s];
                mesh.point(p, unit(p), [u + offset, 1. - v]);
                if i < x && j < y {
                    let a = j * (x + 1) + i;
                    let b = a + x + 1;
                    if j > 0 || theta[0] > 0. {
                        mesh.indices.extend([a + 1, a, b + 1]);
                    }
                    if j + 1 < y || end < PI {
                        mesh.indices.extend([a, b, b + 1]);
                    }
                }
            }
        }
        Some(mesh)
    }

    /// Y-axis frustum, also usable for cones by setting the top radius to zero.
    /// Radii are [top, bottom], segments [radial, height], angles [start, sweep].
    pub fn cylinder(
        [top, bottom]: [f64; 2],
        height: f64,
        [x, y]: [u32; 2],
        open: bool,
        theta: [f64; 2],
    ) -> Option<Self> {
        if height == 0.
            || ![top, bottom, height, theta[0], theta[1]]
                .into_iter()
                .all(f64::is_finite)
        {
            return None;
        }
        let sides = grid([x, y])?;
        let caps = if open {
            0
        } else {
            u32::from(top > 0.) + u32::from(bottom > 0.)
        };
        let mut mesh = Self::new(sides + caps * (2 * x + 1))?;
        let slope = (bottom - top) / height;
        let angle = |u: f64| (u * theta[1] + theta[0]).sin_cos();
        for j in 0..=y {
            let v = j as f64 / y as f64;
            let r = v * (bottom - top) + top;
            for i in 0..=x {
                let u = i as f64 / x as f64;
                let (s, c) = angle(u);
                mesh.point(
                    [r * s, -v * height + height * 0.5, r * c],
                    unit([s, slope, c]),
                    [u, 1. - v],
                );
            }
        }
        for i in 0..x {
            for j in 0..y {
                let a = j * (x + 1) + i;
                let b = a + x + 1;
                if top > 0. || j > 0 {
                    mesh.indices.extend([a, b, a + 1]);
                }
                if bottom > 0. || j + 1 < y {
                    mesh.indices.extend([b, b + 1, a + 1]);
                }
            }
        }
        mesh.group(0);
        for (r, sign, slot) in [(top, 1., 1), (bottom, -1., 2)] {
            if open || r <= 0. {
                continue;
            }
            let h = height * 0.5 * sign;
            let normal = [0., sign, 0.];
            let center = mesh.count();
            for _ in 0..x {
                mesh.point([0., h, 0.], normal, [0.5; 2]);
            }
            for i in 0..=x {
                let (s, c) = angle(i as f64 / x as f64);
                mesh.point(
                    [r * s, h, r * c],
                    normal,
                    [c * 0.5 + 0.5, s * 0.5 * sign + 0.5],
                );
                if i < x {
                    let edge = center + x + i;
                    mesh.indices.extend(if slot == 1 {
                        [edge, edge + 1, center + i]
                    } else {
                        [edge + 1, edge, center + i]
                    });
                }
            }
            mesh.group(slot);
        }
        Some(mesh)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn geometry_primitive_limits_and_winding() {
        assert!(PrimitiveMesh::plane([1.; 2], [u32::MAX; 2]).is_none());
        assert!(PrimitiveMesh::cuboid([1.; 3], [512; 3]).is_none());
        let cube = PrimitiveMesh::cuboid([1.; 3], [1; 3]).unwrap();
        assert_eq!(cube.count(), 24);
        assert_eq!(cube.groups[5], [30, 6, 5]);
        let normals = crate::geometry::vertex_normals(
            crate::world::Jobs::serial(),
            &cube.positions,
            crate::geometry::Triangles::U32(&cube.indices),
        )
        .unwrap();
        assert_eq!(normals, cube.normals);
        let cone = PrimitiveMesh::cylinder([0., 1.], 2., [8, 1], false, [0., 2. * PI]).unwrap();
        assert_eq!(cone.groups, [[0, 24, 0], [24, 24, 2]]);
        assert_eq!(
            PrimitiveMesh::sphere(1., [8, 4], [0., 2. * PI], [0., PI])
                .unwrap()
                .indices
                .len(),
            144
        );
    }
}
