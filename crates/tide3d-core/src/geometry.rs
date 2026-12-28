//! Indexed unit primitives for instancing. All shapes fit in the same unit box.
use crate::{Mat4, Mesh, Vec3, Vertex};
use std::{
    collections::HashMap,
    f32::consts::{PI, TAU},
};

/// Shapes are centered at the origin. Use transforms to set position and size.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Geometry {
    /// A unit cube with independent normals and UVs on each face.
    Box,
    /// Radius 0.5, poles on the Y axis.
    Sphere,
    /// A closed cylinder of radius 0.5 and height 1, along Y.
    Cylinder,
    /// A closed cone of radius 0.5, tip at Y = 0.5, base at Y = -0.5.
    Cone,
    /// A ring in the XY plane, major radius 0.37 and tube radius 0.13.
    Torus,
    /// A unit square in the XY plane facing +Z.
    Plane,
    /// Radius 0.5, four subdivisions along each edge, 320 smooth triangles.
    Icosahedron,
}

impl Geometry {
    /// Build a new full-detail mesh with white material and identity transform.
    /// Use [GeometryCache] to share meshes among objects.
    pub fn mesh(self) -> Mesh {
        self.build(false)
    }

    /// Build a new, coarser mesh with the same size, orientation and UV layout.
    pub fn lod(self) -> Mesh {
        self.build(true)
    }

    /// Whether the second level of detail reduces triangle count.
    pub const fn has_lod(self) -> bool {
        !matches!(self, Self::Box | Self::Plane)
    }

    fn build(self, coarse: bool) -> Mesh {
        const X: Vec3 = Vec3::X;
        const Y: Vec3 = Vec3::Y;
        const Z: Vec3 = Vec3::Z;
        let mut b = Builder::default();
        let sides = if coarse { 8 } else { 48 };
        match self {
            Self::Box => {
                for (right, up) in [(X, Y), (-X, Y), (-Z, Y), (Z, Y), (X, -Z), (X, Z)] {
                    let center = 0.5 * right.cross(up);
                    b.face(center, right, up);
                }
            }
            Self::Plane => b.face(Vec3::ZERO, X, Y),
            Self::Icosahedron => b.icosahedron(if coarse { 2 } else { 4 }),
            Self::Sphere => b.grid(sides, sides / 2, Poles::Both, |u, v| {
                let normal = if v == 0. {
                    Y
                } else if v == 1. {
                    -Y
                } else {
                    let (r, y) = (PI * v).sin_cos();
                    r * radial(u) + y * Y
                };
                (normal * 0.5, normal)
            }),
            Self::Cylinder => {
                b.grid(sides, 1, Poles::None, |u, v| {
                    let n = radial(u);
                    (0.5 * n + (0.5 - v) * Y, n)
                });
                b.cap(sides, true);
                b.cap(sides, false);
            }
            Self::Cone => {
                b.grid(sides, 1, Poles::Top, |u, v| {
                    let r = radial(u);
                    (0.5 * v * r + (0.5 - v) * Y, (r + 0.5 * Y).normalize())
                });
                b.cap(sides, false);
            }
            Self::Torus => {
                let (major, tube) = if coarse { (12, 8) } else { (48, 16) };
                b.grid(major, tube, Poles::None, |u, v| {
                    let (su, cu) = turn(u);
                    let (sv, cv) = turn(v);
                    let r = Vec3::new(cu, su, 0.);
                    let n = cv * r - sv * Z;
                    (0.37 * r + 0.13 * n, n)
                });
            }
        }
        Mesh {
            vertices: b.vertices,
            indices: b.indices,
            material: Default::default(),
            transform: Mat4::IDENTITY,
        }
    }
}

/// Lazily generated CPU meshes. One cache can serve many instance batches.
///
/// ```
/// use tide3d_core::{Geometry, GeometryCache};
/// let mut cache = GeometryCache::new();
/// let (high, low) = cache.get(Geometry::Sphere);
/// assert!(low.indices.len() < high.indices.len());
/// assert_eq!(cache.len(), 1);
/// ```
#[derive(Default)]
pub struct GeometryCache {
    meshes: HashMap<Geometry, (Mesh, Option<Mesh>)>,
}

impl GeometryCache {
    pub fn new() -> Self {
        Self::default()
    }

    /// Get the full and coarse meshes, generating them only on the first use.
    /// A box or plane shares the same mesh between levels.
    pub fn get(&mut self, shape: Geometry) -> (&Mesh, &Mesh) {
        let (high, low) = self
            .meshes
            .entry(shape)
            .or_insert_with(|| (shape.mesh(), shape.has_lod().then(|| shape.lod())));
        (high, low.as_ref().unwrap_or(high))
    }

    /// Number of cached shapes, independent of their detail levels.
    pub fn len(&self) -> usize {
        self.meshes.len()
    }

    pub fn is_empty(&self) -> bool {
        self.meshes.is_empty()
    }

    pub fn clear(&mut self) {
        self.meshes.clear();
    }
}

// Keep both edges of a UV seam at exactly the same position.
fn turn(t: f32) -> (f32, f32) {
    if t == 1. {
        (0., 1.)
    } else {
        (TAU * t).sin_cos()
    }
}

fn radial(u: f32) -> Vec3 {
    let (s, c) = turn(u);
    Vec3::new(s, 0., c)
}

#[derive(Default)]
struct Builder {
    vertices: Vec<Vertex>,
    indices: Vec<u32>,
}

#[derive(Clone, Copy)]
enum Poles {
    None,
    Top,
    Both,
}

impl Builder {
    fn vertex(&mut self, position: Vec3, normal: Vec3, uv: [f32; 2]) {
        self.vertices.push(Vertex {
            position: position.to_array(),
            normal: normal.to_array(),
            uv,
        });
    }

    fn face(&mut self, center: Vec3, right: Vec3, up: Vec3) {
        let normal = right.cross(up);
        self.grid(1, 1, Poles::None, |u, v| {
            (center + (u - 0.5) * right + (0.5 - v) * up, normal)
        });
    }

    // At a pole, use one vertex at each wedge's UV midpoint. Only one
    // triangle per wedge survives, avoiding both holes and degenerate faces.
    fn grid(
        &mut self,
        cols: u32,
        rows: u32,
        poles: Poles,
        sample: impl Fn(f32, f32) -> (Vec3, Vec3),
    ) {
        let mut top = 0;
        let mut top_pole = false;
        for row in 0..=rows {
            let pole = (row == 0 && !matches!(poles, Poles::None))
                || (row == rows && matches!(poles, Poles::Both));
            let bottom = self.vertices.len() as u32;
            let v = row as f32 / rows as f32;
            let offset = if pole { 0.5 } else { 0. };
            for col in 0..cols + u32::from(!pole) {
                let u = (col as f32 + offset) / cols as f32;
                let (position, normal) = sample(u, v);
                self.vertex(position, normal, [u, v]);
            }
            if row > 0 {
                for i in 0..cols {
                    let a = top + i;
                    let b = bottom + i;
                    let c = a + u32::from(!top_pole);
                    if !top_pole {
                        self.indices.extend([a, b, c]);
                    }
                    if !pole {
                        self.indices.extend([c, b, b + 1]);
                    }
                }
            }
            top = bottom;
            top_pole = pole;
        }
    }

    fn icosahedron(&mut self, divisions: u32) {
        use glam::DVec3;
        let phi = (5_f64.sqrt() + 1.) / 2.;
        let mut corners = Vec::with_capacity(12);
        for x in [-1., 1.] {
            for y in [-phi, phi] {
                corners.extend([
                    DVec3::new(x, y, 0.),
                    DVec3::new(0., x, y),
                    DVec3::new(y, 0., x),
                ]);
            }
        }
        // The 20 equilateral faces consist of triples at pairwise distance 2.
        let adjacent = |a: DVec3, b: DVec3| a.distance_squared(b) < 4.01;
        for (i, &a) in corners.iter().enumerate() {
            for (j, &b) in corners.iter().enumerate().skip(i + 1) {
                if !adjacent(a, b) {
                    continue;
                }
                for &c in &corners[j + 1..] {
                    if !adjacent(a, c) || !adjacent(b, c) {
                        continue;
                    }
                    let (b, c) = if a.dot(b.cross(c)) > 0. {
                        (b, c)
                    } else {
                        (c, b)
                    };
                    // Project a triangular grid onto the sphere. Integer
                    // barycentric weights keep shared edge positions identical.
                    let mut top = 0;
                    for row in 0..=divisions {
                        let bottom = self.vertices.len() as u32;
                        let last = divisions - row;
                        for col in 0..=last {
                            let p =
                                a * f64::from(last - col) + b * f64::from(col) + c * f64::from(row);
                            let n = p.normalize().as_vec3();
                            let uv = [col, row].map(|i| i as f32 / divisions as f32);
                            self.vertex(0.5 * n, n, uv);
                            if row > 0 {
                                let (u, v) = (top + col, bottom + col);
                                self.indices.extend([u, u + 1, v]);
                                if col < last {
                                    self.indices.extend([u + 1, v + 1, v]);
                                }
                            }
                        }
                        top = bottom;
                    }
                }
            }
        }
    }

    fn cap(&mut self, sides: u32, upper: bool) {
        let sign = if upper { 1. } else { -1. };
        let normal = sign * Vec3::Y;
        let center = 0.5 * normal;
        let start = self.vertices.len() as u32;
        self.vertex(center, normal, [0.5, 0.5]);
        for i in 0..sides {
            let p = center + 0.5 * radial(i as f32 / sides as f32);
            self.vertex(p, normal, [p.x + 0.5, sign * p.z + 0.5]);
            let a = start + 1 + i;
            let b = start + 1 + (i + 1) % sides;
            self.indices
                .extend(if upper { [start, a, b] } else { [start, b, a] });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SHAPES: [(Geometry, usize, usize); 7] = [
        (Geometry::Box, 12, 12),
        (Geometry::Sphere, 2208, 48),
        (Geometry::Cylinder, 192, 32),
        (Geometry::Cone, 96, 16),
        (Geometry::Torus, 1536, 192),
        (Geometry::Plane, 2, 2),
        (Geometry::Icosahedron, 320, 80),
    ];

    #[test]
    fn sizes_and_normals_are_consistent_across_levels() {
        for (shape, high, low) in SHAPES {
            assert_eq!(shape.has_lod(), high > low);
            for (mesh, triangles) in [(shape.mesh(), high), (shape.lod(), low)] {
                assert_eq!(mesh.indices.len(), 3 * triangles);
                assert_eq!(mesh.transform, Mat4::IDENTITY);
                assert_eq!(mesh.material, Default::default());
                let mut max = Vec3::NEG_INFINITY;
                let mut min = Vec3::INFINITY;
                for v in mesh.vertices {
                    let p = Vec3::from(v.position);
                    let n = Vec3::from(v.normal);
                    min = min.min(p);
                    max = max.max(p);
                    assert!(p.is_finite() && n.is_normalized());
                    assert!(v.uv.iter().all(|c| (0.0..=1.0).contains(c)));
                    match shape {
                        Geometry::Plane => assert_eq!(n, Vec3::Z),
                        Geometry::Sphere | Geometry::Icosahedron => {
                            assert!(n.abs_diff_eq(p * 2., 1e-6))
                        }
                        Geometry::Torus => {
                            let center = Vec3::new(p.x, p.y, 0.).normalize() * 0.37;
                            assert!((p - center).abs_diff_eq(n * 0.13, 1e-6));
                        }
                        _ => assert!(p.dot(n) > 0., "{shape:?} inward normal"),
                    }
                }
                let mut extent = Vec3::splat(0.5);
                if shape == Geometry::Plane {
                    extent.z = 0.;
                }
                if shape == Geometry::Torus {
                    extent.z = 0.13;
                }
                assert!(max.abs_diff_eq(extent, 1e-6), "{shape:?} maximum {max}");
                assert!(min.abs_diff_eq(-extent, 1e-6), "{shape:?} minimum {min}");
            }
        }
    }

    #[test]
    fn indices_have_outward_winding_and_no_collapsed_faces_or_uvs() {
        for (shape, _, _) in SHAPES {
            for mesh in [shape.mesh(), shape.lod()] {
                let mut referenced = vec![false; mesh.vertices.len()];
                for tri in mesh.indices.as_chunks::<3>().0 {
                    let corners = tri.map(|i| {
                        referenced[i as usize] = true;
                        mesh.vertices[i as usize]
                    });
                    let [a, b, c] = corners.map(|v| Vec3::from(v.position));
                    let cross = (b - a).cross(c - a);
                    for vertex in corners {
                        assert!(
                            cross.dot(Vec3::from(vertex.normal)) > 0.,
                            "{shape:?} {tri:?}"
                        );
                    }
                    let [a, b, c] = corners.map(|v| glam::Vec2::from(v.uv));
                    assert!(
                        (b - a).perp_dot(c - a).abs() > 0.,
                        "{shape:?} collapsed UVs"
                    );
                }
                assert!(referenced.into_iter().all(|used| used));
            }
        }
    }

    #[test]
    fn duplicated_seams_close_without_cracks() {
        for (shape, _, _) in SHAPES {
            for mesh in [shape.mesh(), shape.lod()] {
                // Weld positions across hard normals and UV seams. Each closed
                // edge must be shared by two oppositely wound triangles.
                let mut edges = HashMap::new();
                for tri in mesh.indices.as_chunks::<3>().0 {
                    let [a, b, c] = tri.map(|i| {
                        mesh.vertices[i as usize]
                            .position
                            .map(|x| if x == 0. { 0 } else { x.to_bits() })
                    });
                    for (from, to) in [(a, b), (b, c), (c, a)] {
                        assert!(
                            edges.insert((from, to), ()).is_none(),
                            "{shape:?} duplicate edge"
                        );
                    }
                }
                let open = edges
                    .keys()
                    .filter(|&&(a, b)| !edges.contains_key(&(b, a)))
                    .count();
                assert_eq!(
                    open,
                    if shape == Geometry::Plane { 4 } else { 0 },
                    "{shape:?} open edges"
                );
            }
        }
    }

    #[test]
    fn cache_is_lazy_and_reuses_vertices() {
        let mut cache = GeometryCache::new();
        assert!(cache.is_empty());
        for (i, (shape, _, _)) in SHAPES.into_iter().enumerate() {
            let (a, b) = cache.get(shape);
            assert_eq!(std::ptr::eq(a, b), !shape.has_lod());
            let pointers = (a.vertices.as_ptr(), b.vertices.as_ptr());
            let (a, b) = cache.get(shape);
            assert_eq!(pointers, (a.vertices.as_ptr(), b.vertices.as_ptr()));
            assert_eq!(cache.len(), i + 1);
        }
        cache.clear();
        assert!(cache.is_empty());
        assert_eq!(cache.get(Geometry::Plane).0.indices.len(), 6);
    }
}
