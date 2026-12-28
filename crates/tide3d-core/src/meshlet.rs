//! Offline partition of static, indexed triangle lists for fine-grained culling.
//! Positions are baked in world space. Other vertex attributes can be appended
//! in source order using the same vertex offsets.
use crate::{Mat4, Mesh, Vec3};
use std::ops::Range;

pub const MAX_VERTICES: usize = 64;
pub const MAX_TRIANGLES: usize = 126;

/// One tightly bounded group of triangles in the reordered index stream.
#[derive(Clone, Copy, Debug, PartialEq, bytemuck::Pod, bytemuck::Zeroable)]
#[repr(C)]
pub struct Meshlet {
    pub min: [f32; 3],
    pub first_index: u32,
    pub max: [f32; 3],
    pub index_count: u32,
}

impl Meshlet {
    /// Partition an existing primitive in index order. Bounds are local so
    /// the renderer can reuse them across placement edits. No vertex remap.
    pub fn ordered(mesh: &Mesh) -> Result<Vec<Self>, &'static str> {
        let (triangles, tail) = mesh.indices.as_chunks::<3>();
        if !tail.is_empty() || mesh.indices.len() > u32::MAX as usize {
            return Err("expected an indexed triangle list");
        }
        let mut result = vec![];
        let mut stamp = vec![usize::MAX; mesh.vertices.len()];
        let mut first = 0;
        while first < triangles.len() {
            let mut lo = Vec3::splat(f32::INFINITY);
            let mut hi = -lo;
            let mut used = 0;
            let mut count = 0;
            for triangle in triangles[first..].iter().take(MAX_TRIANGLES) {
                let mut extra = 0;
                for &v in triangle {
                    let last = stamp.get(v as usize).ok_or("index out of bounds")?;
                    if *last != first {
                        extra += 1;
                    }
                }
                if used + extra > MAX_VERTICES {
                    break;
                }
                for &v in triangle {
                    if stamp[v as usize] == first {
                        continue;
                    }
                    stamp[v as usize] = first;
                    used += 1;
                    let p = Vec3::from_array(mesh.vertices[v as usize].position);
                    if !p.is_finite() {
                        return Err("non-finite cluster position");
                    }
                    lo = lo.min(p);
                    hi = hi.max(p);
                }
                count += 1;
            }
            result.push(Self {
                min: lo.to_array(),
                max: hi.to_array(),
                first_index: (first * 3) as u32,
                index_count: (count * 3) as u32,
            });
            first += count;
        }
        Ok(result)
    }
    pub fn indices(self) -> Range<usize> {
        let start = self.first_index as usize;
        start..start + self.index_count as usize
    }

    /// A conservative plane test. A box touching a plane stays visible.
    pub fn visible(self, planes: &[[f32; 4]; 6]) -> bool {
        planes.iter().all(|&[x, y, z, w]| {
            let n = Vec3::new(x, y, z);
            let p = Vec3::select(
                n.cmpge(Vec3::ZERO),
                Vec3::from(self.max),
                Vec3::from(self.min),
            );
            let a = n * p;
            a.element_sum() + w >= -1e-6 * (a.abs().element_sum() + w.abs() + 1.)
        })
    }
}

/// Inward-facing half spaces for the WebGPU clip volume, including 0 <= z <= w.
pub fn frustum_planes(clip: Mat4) -> [[f32; 4]; 6] {
    let [x, y, z, w] = clip.transpose().to_cols_array_2d().map(glam::Vec4::from);
    [w + x, w - x, w + y, w - y, z, w - z].map(|v| v.to_array())
}

/// One static vertex stream, one index stream, and independent meshlet ranges
/// per source primitive. No cluster ever spans a material boundary.
#[derive(Default, Debug)]
pub struct Meshlets {
    positions: Vec<[f32; 3]>,
    indices: Vec<u32>,
    clusters: Vec<Meshlet>,
    primitives: Vec<Range<usize>>,
}

impl Meshlets {
    /// Build a snapshot of the current transformed positions. Empty primitives
    /// get empty ranges. Degenerate triangles are preserved.
    pub fn build(meshes: &[Mesh]) -> Result<Self, &'static str> {
        let mut result = Self::default();
        for mesh in meshes {
            let first = result.clusters.len();
            result.append(mesh)?;
            result.primitives.push(first..result.clusters.len());
        }
        Ok(result)
    }

    pub fn positions(&self) -> &[[f32; 3]] {
        &self.positions
    }
    pub fn indices(&self) -> &[u32] {
        &self.indices
    }
    pub fn clusters(&self) -> &[Meshlet] {
        &self.clusters
    }
    pub fn primitive_ranges(&self) -> &[Range<usize>] {
        &self.primitives
    }

    /// CPU reference and fallback. Reuse the output allocation across views.
    pub fn select(&self, clip: Mat4, output: &mut Vec<u32>) {
        let planes = frustum_planes(clip);
        output.clear();
        for cluster in &self.clusters {
            if cluster.visible(&planes) {
                output.extend_from_slice(&self.indices[cluster.indices()]);
            }
        }
    }

    fn append(&mut self, mesh: &Mesh) -> Result<(), &'static str> {
        if self.positions.len().saturating_add(mesh.vertices.len()) > u32::MAX as usize
            || self.indices.len().saturating_add(mesh.indices.len()) > u32::MAX as usize
        {
            return Err("meshlet stream exceeds u32 limits");
        }
        let (triangles, tail) = mesh.indices.as_chunks::<3>();
        if !tail.is_empty()
            || mesh
                .indices
                .iter()
                .any(|&v| v as usize >= mesh.vertices.len())
        {
            return Err("expected an indexed triangle list");
        }
        if !mesh.transform.is_finite() || mesh.transform.row(3) != glam::Vec4::W {
            return Err("meshlets require a finite affine transform");
        }
        let base = self.positions.len();
        let mut min = Vec3::splat(f32::INFINITY);
        let mut max = -min;
        for v in &mesh.vertices {
            let p = mesh.transform.transform_point3(v.position.into());
            if !p.is_finite() {
                return Err("non-finite meshlet position");
            }
            min = min.min(p);
            max = max.max(p);
            self.positions.push(p.to_array());
        }
        if triangles.is_empty() {
            return Ok(());
        }
        let positions = &self.positions[base..];
        let point = |v: u32| Vec3::from(positions[v as usize]);
        // Sort centers within each primitive. Quantize only the ordering key,
        // always use the original transformed vertices for the actual bounds.
        let scale = 1023. / (max - min).max(Vec3::splat(1e-20));
        let mut order = Vec::with_capacity(triangles.len());
        for (id, &[a, b, c]) in triangles.iter().enumerate() {
            let center = point(a) / 3. + point(b) / 3. + point(c) / 3.;
            let p = ((center - min) * scale)
                .clamp(Vec3::ZERO, Vec3::splat(1023.))
                .as_uvec3();
            let key = spread(p.x) | (spread(p.y) << 1) | (spread(p.z) << 2);
            order.push((key, id as u32));
        }
        order.sort_unstable();
        // Generation stamps avoid repeatedly clearing a primitive-sized bitset.
        let mut used = vec![usize::MAX; positions.len()];
        let mut cursor = 0;
        while cursor < order.len() {
            let first = self.indices.len();
            let mut count = 0;
            let mut min = Vec3::splat(f32::INFINITY);
            let mut max = -min;
            for &(_, id) in order[cursor..].iter().take(MAX_TRIANGLES) {
                let tri = triangles[id as usize];
                let extra = tri.iter().filter(|&&v| used[v as usize] != first).count();
                if count + extra > MAX_VERTICES {
                    break;
                }
                for v in tri {
                    if used[v as usize] != first {
                        used[v as usize] = first;
                        count += 1;
                        min = min.min(point(v));
                        max = max.max(point(v));
                    }
                    self.indices.push(base as u32 + v);
                }
                cursor += 1;
            }
            self.clusters.push(Meshlet {
                min: min.to_array(),
                max: max.to_array(),
                first_index: first as u32,
                index_count: (self.indices.len() - first) as u32,
            });
        }
        Ok(())
    }
}

// Interleave three 10-bit coordinates into a 30-bit Morton code.
fn spread(mut x: u32) -> u32 {
    x = (x | x << 16) & 0x030000ff;
    x = (x | x << 8) & 0x0300f00f;
    x = (x | x << 4) & 0x030c30c3;
    (x | x << 2) & 0x09249249
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Material, Vertex};
    fn mesh(n: u32) -> Mesh {
        Mesh {
            vertices: (0..n)
                .map(|i| Vertex {
                    position: [(i % 7) as f32, (i % 11) as f32, 0.5],
                    normal: [0., 0., 1.],
                    uv: [0., 0.],
                })
                .collect(),
            indices: (0..n).rev().collect(),
            transform: Mat4::IDENTITY,
            material: Material::default(),
        }
    }

    #[test]
    fn bounded_lossless_triangles_with_separate_primitives() {
        let a = mesh(300);
        let mut b = mesh(3);
        b.indices = [0, 1, 1].repeat(400);
        b.transform = Mat4::from_translation(Vec3::X);
        let m = Meshlets::build(&[a.clone(), mesh(0), b]).unwrap();
        assert_eq!(m.primitive_ranges(), &[0..5, 5..5, 5..9]);
        assert_eq!(m.positions()[300], [1., 0., 0.5]);
        let mut expected = a.indices.as_chunks::<3>().0.to_vec();
        expected.extend([[300, 301, 301]; 400]);
        let mut actual = m.indices().as_chunks::<3>().0.to_vec();
        expected.sort();
        actual.sort();
        assert_eq!(expected, actual);
        for &c in m.clusters() {
            let mut vs = m.indices()[c.indices()].to_vec();
            assert!(vs.len() <= 3 * MAX_TRIANGLES);
            vs.sort();
            vs.dedup();
            assert!(vs.len() <= MAX_VERTICES);
            for v in vs {
                let p = Vec3::from(m.positions()[v as usize]);
                assert!(p.cmpge(c.min.into()).all() && p.cmple(c.max.into()).all());
            }
        }
    }
    #[test]
    fn near_plane_straddling_and_clip_boundaries() {
        let mut a = mesh(3);
        a.vertices[0].position[2] = -1.;
        let m = Meshlets::build(&[a]).unwrap();
        let mut out = vec![];
        for (offset, n) in [
            (Vec3::ZERO, 3),
            (Vec3::X, 3),
            (Vec3::X * 1.01, 0),
            (-Vec3::Z, 0),
            (Vec3::Z * 2.1, 0),
        ] {
            m.select(Mat4::from_translation(offset), &mut out);
            assert_eq!(out.len(), n);
        }
    }
    #[test]
    fn empty_and_invalid_input() {
        assert!(Meshlets::build(&[]).unwrap().clusters().is_empty());
        assert!(Meshlets::build(&[mesh(2)]).is_err());
        let mut a = mesh(3);
        a.indices[0] = 3;
        assert!(Meshlets::build(&[a]).is_err());
        let mut b = mesh(3);
        b.vertices[0].position[2] = f32::NAN;
        assert!(Meshlets::build(&[b]).is_err());
        let mut c = mesh(3);
        c.transform = Mat4::perspective_rh(1., 1., 0.1, 100.);
        assert!(Meshlets::build(&[c]).is_err());
    }
}

#[test]
fn ordered_partition_keeps_local_positions_and_triangle_order() {
    let mut mesh = crate::Geometry::Sphere.mesh();
    mesh.transform = Mat4::from_translation(Vec3::splat(100.));
    let clusters = Meshlet::ordered(&mesh).unwrap();
    assert!(clusters.len() > 1);
    let mut i = 0;
    for c in clusters {
        assert_eq!(c.first_index as usize, i);
        let indices = &mesh.indices[c.indices()];
        assert!(indices.len() <= 3 * MAX_TRIANGLES);
        assert!(
            indices
                .iter()
                .collect::<std::collections::HashSet<_>>()
                .len()
                <= MAX_VERTICES
        );
        for &v in indices {
            let p = Vec3::from(mesh.vertices[v as usize].position);
            assert!(p.cmpge(c.min.into()).all() && p.cmple(c.max.into()).all());
        }
        i += indices.len();
    }
    assert_eq!(i, mesh.indices.len());
    mesh.indices[2] = u32::MAX;
    assert!(Meshlet::ordered(&mesh).is_err());
}
