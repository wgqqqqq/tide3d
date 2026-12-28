//! CPU picking against full-detail instance geometry.
use crate::{GeometryCache, Instance, Mat4, Mesh, NodeId, Scene, Vec3};
use glam::DVec3;

/// The closest front-facing triangle hit in a packed instance set.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct InstanceHit {
    /// Stable set-local index for [crate::InstancesMut].
    pub index: usize,
    /// World-space distance from the ray origin.
    pub distance: f32,
    /// World-space intersection point.
    pub point: Vec3,
}

/// Reuse a raycaster to cache the meshes needed for picking.
#[derive(Default)]
pub struct Raycaster {
    geometry: GeometryCache,
}

impl Raycaster {
    pub fn new() -> Self {
        Self::default()
    }

    /// Find the nearest visible instance hit by a world-space ray. The direction
    /// can have any nonzero length. Hidden sets and singular transforms are skipped.
    /// Invalid rays return `None`. The node must be a set in `scene`.
    ///
    /// ```
    /// use tide3d_core::{Geometry, Instance, Raycaster, Scene, Vec3};
    /// let mut scene = Scene::new();
    /// let row = scene.add_instances(Geometry::Box, 5, |i| Instance::new(0xffffff).at(i as f32, 0., 0.));
    /// let hit = Raycaster::new().intersect_instances(&mut scene, row, Vec3::new(2., 0., 4.), -Vec3::Z).unwrap();
    /// assert_eq!(hit.index, 2);
    /// scene.instanced(row).set_color_at(hit.index, 0xff0000);
    /// ```
    pub fn intersect_instances(
        &mut self,
        scene: &mut Scene,
        id: NodeId,
        origin: Vec3,
        direction: Vec3,
    ) -> Option<InstanceHit> {
        let set = scene.instanced(id);
        let (geometry, instances) = set.visible_instances();
        if instances.is_empty() || !origin.is_finite() {
            return None;
        }
        let origin = origin.as_dvec3();
        let direction = direction.as_dvec3().try_normalize()?;
        let (mesh, _) = self.geometry.get(geometry);
        let mut best = f64::INFINITY;
        let mut hit = None;
        for (index, instance) in instances.iter().enumerate() {
            if let Some(distance) = intersect(mesh, instance, origin, direction, best) {
                best = distance;
                hit = Some(InstanceHit {
                    index,
                    distance: distance as f32,
                    point: (origin + direction * distance).as_vec3(),
                });
            }
        }
        hit
    }
}

fn intersect(
    mesh: &Mesh,
    instance: &Instance,
    origin: DVec3,
    direction: DVec3,
    best: f64,
) -> Option<f64> {
    let m = Mat4::from_cols_array(&instance.matrix).as_dmat4();
    // Every built-in geometry fits a centered unit box. Test its transformed
    // world bounds before computing an inverse or touching the triangles.
    let extent = (m.x_axis.abs() + m.y_axis.abs() + m.z_axis.abs()).truncate() * 0.5;
    let center = m.w_axis.truncate() - origin;
    let mut near = 0_f64;
    let mut far = best;
    for axis in 0..3 {
        let d = direction[axis];
        if d == 0. {
            if center[axis].abs() > extent[axis] {
                return None;
            }
        } else {
            let a = (center[axis] - extent[axis]) / d;
            let b = (center[axis] + extent[axis]) / d;
            near = near.max(a.min(b));
            far = far.min(a.max(b));
            if near > far {
                return None;
            }
        }
    }
    if !m.is_finite() || m.determinant() == 0. {
        return None;
    }
    let inverse = m.inverse();
    let o = inverse.transform_point3(origin);
    // Keep the local direction unnormalized so t stays in world units, even
    // under non-uniform scale or shear from a parent transform.
    let d = inverse.transform_vector3(direction);
    let mut closest = best;
    for triangle in mesh.indices.as_chunks::<3>().0 {
        let [a, b, c] = triangle.map(|i| Vec3::from(mesh.vertices[i as usize].position).as_dvec3());
        // Front-facing Möller–Trumbore test, including shared triangle edges.
        let e1 = b - a;
        let e2 = c - a;
        let p = d.cross(e2);
        let det = e1.dot(p);
        if det <= 0. {
            continue;
        }
        let s = o - a;
        let tolerance = 1e-10 * det;
        let u = s.dot(p);
        if u < -tolerance || u > det + tolerance {
            continue;
        }
        let q = s.cross(e1);
        let v = d.dot(q);
        if v < -tolerance || u + v > det + tolerance {
            continue;
        }
        let distance = e2.dot(q) / det;
        if distance >= 0. && distance < closest {
            closest = distance;
        }
    }
    (closest < best).then_some(closest)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Geometry, Object};

    #[test]
    fn nearest_hit_uses_local_index_after_repack_and_parent_edits() {
        let mut scene = Scene::new();
        let other = scene.add(Object::cube(0));
        let parent = scene.add(Object::group().scale(1., 1., 2.).at(1., 0., 0.));
        let set = scene.add_instances_to(parent, Geometry::Box, 2, |i| {
            Instance::new(0).at(0., 0., i as f32)
        });
        let mut picker = Raycaster::new();
        let mut cast = |s: &mut Scene| {
            picker.intersect_instances(s, set, Vec3::new(1., 0., 5.), -3. * Vec3::Z)
        };
        let hit = cast(&mut scene).unwrap();
        assert_eq!(hit.index, 1);
        assert_eq!(hit.point, Vec3::new(1., 0., 3.));
        assert_eq!(hit.distance, 2.);
        scene.set_visible(other, false);
        assert_eq!(cast(&mut scene), Some(hit));
        scene.set_visible(parent, false);
        assert!(cast(&mut scene).is_none());
        scene.set_visible(parent, true);
        scene.instanced(set).set_position_at(1, 0., 0., 4.);
        assert_eq!(cast(&mut scene).unwrap().index, 0);
        scene.object(parent).set_scale(0., 1., 1.);
        assert!(cast(&mut scene).is_none());
    }

    #[test]
    fn triangle_tests_reject_the_hole_and_back_faces() {
        let mut scene = Scene::new();
        let ring = scene.add_instances(Geometry::Torus, 1, |_| Instance::new(0));
        let plane = scene.add_instances(Geometry::Plane, 1, |_| Instance::new(0));
        let mut picker = Raycaster::new();
        let mut cast =
            |id, origin, direction| picker.intersect_instances(&mut scene, id, origin, direction);
        assert!(cast(ring, Vec3::Z, -Vec3::Z).is_none());
        assert!(cast(ring, Vec3::new(0.36, 0., 1.), -Vec3::Z).is_some());
        assert!(cast(plane, Vec3::Z, -Vec3::Z).is_some());
        assert!(cast(plane, -Vec3::Z, Vec3::Z).is_none());
        assert!(cast(plane, Vec3::Z, Vec3::ZERO).is_none());
        assert!(cast(plane, Vec3::NAN, Vec3::Z).is_none());
    }

    #[test]
    fn central_diagonal_ray_selects_the_nearest_icosahedron() {
        let mut scene = Scene::new();
        let set = scene.add_instances(Geometry::Icosahedron, 10, |i| {
            let p = 4.5 - i as f32;
            Instance::new(0xffffff).at(p, p, p)
        });
        let hit = Raycaster::new()
            .intersect_instances(&mut scene, set, Vec3::splat(10.), -Vec3::ONE)
            .unwrap();
        assert_eq!(hit.index, 0);
        assert!((hit.point - Vec3::splat(4.5)).length() < 0.5);
        assert!((hit.point - Vec3::splat(4.5)).length() > 0.47);
    }
}
