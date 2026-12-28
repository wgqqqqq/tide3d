//! Area-weighted sampling of local-space indexed meshes.
use crate::{Mesh, Vec3};

/// Precompute a distribution once, then sample a point and a smooth normal
/// in O(log triangle count). Independent of the mesh's GPU residency.
pub struct SurfaceSampler {
    faces: Vec<Face>,
    cumulative: Vec<f32>,
}
struct Face {
    positions: [Vec3; 3],
    normals: [Vec3; 3],
    normal: Vec3,
}
impl SurfaceSampler {
    pub fn new(mesh: &Mesh) -> Result<Self, String> {
        let (triangles, rest) = mesh.indices.as_chunks::<3>();
        if !rest.is_empty() {
            return Err("Expected triangles".into());
        }
        let mut cumulative = Vec::with_capacity(triangles.len());
        let mut faces = Vec::with_capacity(triangles.len());
        let mut total = 0.;
        for tri in triangles {
            if tri.iter().any(|&i| i as usize >= mesh.vertices.len()) {
                return Err("Invalid surface index".into());
            }
            let vertices = tri.map(|i| mesh.vertices[i as usize]);
            let positions = vertices.map(|v| Vec3::from_array(v.position));
            let [a, b, c] = positions.map(|v| v.as_dvec3());
            let cross = (b - a).cross(c - a);
            let area = (cross.length() * 0.5) as f32;
            if area == 0. {
                continue;
            }
            total += f64::from(area);
            if !(total as f32).is_finite() {
                return Err("Expected finite surface area".into());
            }
            faces.push(Face {
                positions,
                normals: vertices.map(|v| Vec3::from_array(v.normal)),
                normal: cross.normalize().as_vec3(),
            });
            cumulative.push(total as f32);
        }
        if faces.is_empty() {
            return Err("Expected nonzero surface area".into());
        }
        Ok(Self { faces, cumulative })
    }
    /// Supply three independent uniform samples in [0,1). No global RNG state.
    pub fn sample(&self, [t, mut u, mut v]: [f64; 3]) -> (Vec3, Vec3) {
        let last = self.faces.len() - 1;
        let r = t * f64::from(self.cumulative[last]);
        let i = self
            .cumulative
            .partition_point(|&w| f64::from(w) <= r)
            .min(last);
        if u + v > 1. {
            u = 1. - u;
            v = 1. - v;
        }
        let face = &self.faces[i];
        let blend = |[a, b, c]: [Vec3; 3]| {
            (a.as_dvec3() * u + b.as_dvec3() * v + c.as_dvec3() * (1. - u - v)).as_vec3()
        };
        (
            blend(face.positions),
            blend(face.normals).try_normalize().unwrap_or(face.normal),
        )
    }
}

#[test]
fn samples_surface_with_degenerate_faces_and_invalid_indices() {
    let mut mesh = crate::Geometry::Plane.mesh();
    mesh.indices.extend([0, 0, 0]);
    let sampler = SurfaceSampler::new(&mesh).unwrap();
    assert_eq!(sampler.faces.len(), 2);
    for t in [0., 0.25, 0.75, 1.] {
        let (p, n) = sampler.sample([t, 0.8, 0.9]);
        assert!(p.abs().max_element() <= 0.5);
        assert_eq!(n, Vec3::Z);
    }
    mesh.indices = vec![0, 0, 0];
    assert!(SurfaceSampler::new(&mesh).is_err());
    mesh.indices[0] = u32::MAX;
    assert!(SurfaceSampler::new(&mesh).is_err());
}
