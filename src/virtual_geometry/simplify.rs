//! Short-edge contractions on the original indexed primitive. Keep a locked
//! border at split vertices, UV seams and non-manifold edges.
use super::*;
use std::collections::HashMap;

pub(crate) fn proxy(mesh: &Mesh) -> Option<Proxy> {
    let target = (mesh.indices.len() / 3 / 3).max(24);
    if mesh.indices.len() / 3 <= target {
        return None;
    }
    let vertices = &mesh.vertices;
    let pos = |i: u32| Vec3::from(vertices[i as usize].position);
    let mut triangles = mesh.indices.as_chunks::<3>().0.to_vec();
    for _ in 0..10 {
        if triangles.len() <= target {
            break;
        }
        let mut incident = vec![Vec::new(); vertices.len()];
        let mut edges = HashMap::<(u32, u32), u32>::new();
        for (face, tri) in triangles.iter().enumerate() {
            for i in 0..3 {
                let (a, b) = (tri[i], tri[(i + 1) % 3]);
                incident[a as usize].push(face);
                *edges.entry((a.min(b), a.max(b))).or_default() += 1;
            }
        }
        let mut locked = vec![false; vertices.len()];
        let mut order = Vec::new();
        for ((a, b), count) in edges {
            if count != 2 || a == b {
                locked[a as usize] = true;
                locked[b as usize] = true;
            } else {
                order.push((pos(a).distance_squared(pos(b)), a, b));
            }
        }
        order.sort_unstable_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)).then(a.2.cmp(&b.2)));
        let mut map: Vec<_> = (0..vertices.len() as u32).collect();
        let mut reductions = 0;
        for (_, a, b) in order {
            if locked[a as usize] || locked[b as usize] {
                continue;
            }
            let fans = |v: u32| {
                incident[v as usize]
                    .iter()
                    .flat_map(|&id| triangles[id])
                    .filter(move |&i| i != v)
            };
            // Require the two common neighbors of an ordinary interior edge.
            // Never weld across a third edge or pinch two sheets together.
            let mut common = Vec::with_capacity(3);
            for n in fans(a) {
                if fans(b).any(|i| i == n) && !common.contains(&n) {
                    common.push(n);
                }
            }
            if common.len() != 2
                || incident[a as usize].len() <= 3
                || incident[b as usize].len() <= 3
            {
                continue;
            }
            let valid = incident[b as usize].iter().all(|&id| {
                let tri = triangles[id];
                if tri.contains(&a) {
                    return true;
                }
                let normal = |[x, y, z]: [u32; 3]| (pos(y) - pos(x)).cross(pos(z) - pos(x));
                let old = normal(tri);
                let new = normal(tri.map(|i| if i == b { a } else { i }));
                // Reject inverted, flattened and severely rotated neighbors.
                let dot = new.dot(old);
                dot > 0. && dot * dot > 0.25 * old.length_squared() * new.length_squared()
            });
            if !valid {
                continue;
            }
            map[b as usize] = a;
            // One disjoint ring per round. Recompute topology before any
            // further edit to a touched triangle.
            for v in fans(a).chain(fans(b)) {
                locked[v as usize] = true
            }
            reductions += 2;
            if triangles.len() <= target + reductions {
                break;
            }
        }
        if reductions == 0 {
            break;
        }
        triangles.retain_mut(|t| {
            *t = t.map(|i| map[i as usize]);
            t[0] != t[1] && t[0] != t[2] && t[1] != t[2]
        });
    }
    if triangles.is_empty() || triangles.len() * 3 >= mesh.indices.len() {
        return None;
    }
    let mut map = vec![u32::MAX; vertices.len()];
    let mut coarse = Mesh {
        vertices: Vec::new(),
        indices: Vec::with_capacity(triangles.len() * 3),
        material: mesh.material.clone(),
        transform: mesh.transform,
    };
    for v in triangles.into_iter().flatten() {
        let next = &mut map[v as usize];
        if *next == u32::MAX {
            *next = coarse.vertices.len() as u32;
            coarse.vertices.push(vertices[v as usize]);
        }
        coarse.indices.push(*next);
    }
    let mut min = Vec3::splat(f32::INFINITY);
    let mut max = -min;
    for v in vertices {
        let p = Vec3::from(v.position);
        min = min.min(p);
        max = max.max(p);
    }
    Some(Proxy {
        mesh: coarse,
        bounds: Meshlet {
            min: min.to_array(),
            max: max.to_array(),
            first_index: 0,
            index_count: mesh.indices.len() as u32,
        },
    })
}

#[test]
fn preserves_open_borders_and_is_repeatable() {
    use crate::{Material, Vertex};
    let mut mesh = Mesh {
        vertices: Vec::new(),
        indices: Vec::new(),
        material: Material::default(),
        transform: Mat4::IDENTITY,
    };
    for y in 0..=12 {
        for x in 0..=12 {
            mesh.vertices.push(Vertex {
                position: [x as f32, y as f32, 0.],
                normal: [0., 0., 1.],
                uv: [x as f32 / 12., y as f32 / 12.],
            });
            let i = y * 13 + x;
            if x < 12 && y < 12 {
                mesh.indices
                    .extend([i, i + 1, i + 13, i + 13, i + 1, i + 14]);
            }
        }
    }
    let m = proxy(&mesh).unwrap().mesh;
    assert!(m.indices.len() < mesh.indices.len());
    assert_eq!(m, proxy(&mesh).unwrap().mesh);
    for v in &mesh.vertices {
        if v.uv.iter().any(|a| *a == 0. || *a == 1.) {
            assert!(m.vertices.contains(v))
        }
    }
    let mut area = 0.;
    for t in m.indices.as_chunks::<3>().0 {
        let [x, y, z] = t.map(|v| Vec3::from(m.vertices[v as usize].position));
        let size = (y - x).cross(z - x).z;
        assert!(size > 0.);
        area += size;
    }
    assert_eq!(area, 288.);
}
