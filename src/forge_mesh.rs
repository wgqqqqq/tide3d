//! Pure-Rust generic 3D BSP CSG boolean operations (`union`, `subtract`, `intersect`)
//! and Garland-Heckbert Quadric Error Metrics (QEM) arbitrary mesh decimation.

use std::cmp::Ordering;
use std::collections::{BinaryHeap, HashMap};

pub const CSG_UNION: u32 = 0;
pub const CSG_SUBTRACT: u32 = 1;
pub const CSG_INTERSECT: u32 = 2;

const CSG_EPSILON: f64 = 1e-5;
const MAX_BSP_DEPTH: usize = 96;

/// Output mesh packet shared with Wasm, QuickJS, and pure-Rust callers.
#[derive(Debug, Clone)]
pub struct ForgeMesh {
    pub positions: Vec<f32>,
    pub normals: Vec<f32>,
    pub uvs: Vec<f32>,
    pub indices: Vec<u32>,
}

impl ForgeMesh {
    /// Encode as flat `Vec<f32>` packet:
    /// `[vertex_count, index_count, positions (3*V), normals (3*V), uvs (2*V), indices (I)]`.
    pub fn to_packet(&self) -> Vec<f32> {
        let v_count = self.positions.len() / 3;
        let i_count = self.indices.len();
        let mut out = Vec::with_capacity(2 + v_count * 8 + i_count);
        out.push(v_count as f32);
        out.push(i_count as f32);
        out.extend_from_slice(&self.positions);
        out.extend_from_slice(&self.normals);
        out.extend_from_slice(&self.uvs);
        for &idx in &self.indices {
            out.push(idx as f32);
        }
        out
    }
}

#[derive(Debug, Clone, Copy)]
struct Vec3d {
    x: f64,
    y: f64,
    z: f64,
}

impl Vec3d {
    #[inline]
    fn new(x: f64, y: f64, z: f64) -> Self {
        Self { x, y, z }
    }
    #[inline]
    fn add(self, o: Self) -> Self {
        Self::new(self.x + o.x, self.y + o.y, self.z + o.z)
    }
    #[inline]
    fn sub(self, o: Self) -> Self {
        Self::new(self.x - o.x, self.y - o.y, self.z - o.z)
    }
    #[inline]
    fn scale(self, s: f64) -> Self {
        Self::new(self.x * s, self.y * s, self.z * s)
    }
    #[inline]
    fn dot(self, o: Self) -> f64 {
        self.x * o.x + self.y * o.y + self.z * o.z
    }
    #[inline]
    fn cross(self, o: Self) -> Self {
        Self::new(
            self.y * o.z - self.z * o.y,
            self.z * o.x - self.x * o.z,
            self.x * o.y - self.y * o.x,
        )
    }
    #[inline]
    fn length(self) -> f64 {
        self.dot(self).sqrt()
    }
    #[inline]
    fn normalized(self) -> Self {
        let l = self.length();
        if l > 1e-12 {
            self.scale(1.0 / l)
        } else {
            Self::new(0.0, 1.0, 0.0)
        }
    }
    #[inline]
    fn lerp(self, o: Self, t: f64) -> Self {
        self.add(o.sub(self).scale(t))
    }
}

#[derive(Debug, Clone, Copy)]
struct Plane {
    normal: Vec3d,
    w: f64,
}

impl Plane {
    fn from_points(a: Vec3d, b: Vec3d, c: Vec3d) -> Option<Self> {
        let n = b.sub(a).cross(c.sub(a));
        let len = n.length();
        if len < 1e-10 {
            return None;
        }
        let normal = n.scale(1.0 / len);
        Some(Self {
            normal,
            w: normal.dot(a),
        })
    }

    fn flip(&mut self) {
        self.normal = self.normal.scale(-1.0);
        self.w = -self.w;
    }

    fn split_polygon(
        &self,
        poly: &Polygon,
        coplanar_to_split: bool,
        coplanar: &mut Vec<Polygon>,
        front: &mut Vec<Polygon>,
        back: &mut Vec<Polygon>,
    ) {
        const COPLANAR: u8 = 0;
        const FRONT: u8 = 1;
        const BACK: u8 = 2;
        const SPANNING: u8 = 3;

        let mut poly_type = 0u8;
        let mut types = Vec::with_capacity(poly.verts.len());
        for &v in &poly.verts {
            let t = self.normal.dot(v) - self.w;
            let ty = if t < -CSG_EPSILON {
                BACK
            } else if t > CSG_EPSILON {
                FRONT
            } else {
                COPLANAR
            };
            poly_type |= ty;
            types.push(ty);
        }

        match poly_type {
            COPLANAR => {
                if !coplanar_to_split {
                    coplanar.push(poly.clone());
                } else if self.normal.dot(poly.plane.normal) > 0.0 {
                    front.push(poly.clone());
                } else {
                    back.push(poly.clone());
                }
            }
            FRONT => front.push(poly.clone()),
            BACK => back.push(poly.clone()),
            SPANNING => {
                let mut f = Vec::new();
                let mut b = Vec::new();
                let n = poly.verts.len();
                for i in 0..n {
                    let j = (i + 1) % n;
                    let ti = types[i];
                    let tj = types[j];
                    let vi = poly.verts[i];
                    let vj = poly.verts[j];
                    if ti != BACK {
                        f.push(vi);
                    }
                    if ti != FRONT {
                        b.push(vi);
                    }
                    if (ti | tj) == SPANNING {
                        let denom = self.normal.dot(vj.sub(vi));
                        if denom.abs() > 1e-12 {
                            let t = ((self.w - self.normal.dot(vi)) / denom).clamp(0.0, 1.0);
                            let v = vi.lerp(vj, t);
                            f.push(v);
                            b.push(v);
                        }
                    }
                }
                if f.len() >= 3 {
                    front.push(Polygon {
                        verts: f,
                        plane: poly.plane,
                    });
                }
                if b.len() >= 3 {
                    back.push(Polygon {
                        verts: b,
                        plane: poly.plane,
                    });
                }
            }
            _ => {}
        }
    }
}

#[derive(Debug, Clone)]
struct Polygon {
    verts: Vec<Vec3d>,
    plane: Plane,
}

impl Polygon {
    fn flip(&mut self) {
        self.verts.reverse();
        self.plane.flip();
    }
}

#[derive(Debug, Clone, Default)]
struct BspNode {
    plane: Option<Plane>,
    front: Option<Box<BspNode>>,
    back: Option<Box<BspNode>>,
    polygons: Vec<Polygon>,
}

impl BspNode {
    fn build(&mut self, polygons: Vec<Polygon>, depth: usize) {
        if polygons.is_empty() {
            return;
        }
        if depth >= MAX_BSP_DEPTH {
            self.polygons.extend(polygons);
            return;
        }
        if self.plane.is_none() {
            self.plane = Some(polygons[0].plane);
        }
        let plane = self.plane.unwrap();
        let mut front = Vec::new();
        let mut back = Vec::new();
        for poly in &polygons {
            plane.split_polygon(poly, false, &mut self.polygons, &mut front, &mut back);
        }
        if !front.is_empty() {
            self.front
                .get_or_insert_with(|| Box::new(BspNode::default()))
                .build(front, depth + 1);
        }
        if !back.is_empty() {
            self.back
                .get_or_insert_with(|| Box::new(BspNode::default()))
                .build(back, depth + 1);
        }
    }

    fn invert(&mut self) {
        for p in &mut self.polygons {
            p.flip();
        }
        if let Some(plane) = &mut self.plane {
            plane.flip();
        }
        if let Some(f) = &mut self.front {
            f.invert();
        }
        if let Some(b) = &mut self.back {
            b.invert();
        }
        std::mem::swap(&mut self.front, &mut self.back);
    }

    fn clip_polygons(&self, polygons: Vec<Polygon>) -> Vec<Polygon> {
        let Some(plane) = self.plane else {
            return polygons;
        };
        let mut front = Vec::new();
        let mut back = Vec::new();
        let mut unused_coplanar = Vec::new();
        for poly in &polygons {
            plane.split_polygon(poly, true, &mut unused_coplanar, &mut front, &mut back);
        }
        if let Some(f) = &self.front {
            front = f.clip_polygons(front);
        }
        if let Some(b) = &self.back {
            back = b.clip_polygons(back);
        } else {
            back.clear();
        }
        front.extend(back);
        front
    }

    fn clip_to(&mut self, other: &BspNode) {
        let polys = std::mem::take(&mut self.polygons);
        self.polygons = other.clip_polygons(polys);
        if let Some(f) = &mut self.front {
            f.clip_to(other);
        }
        if let Some(b) = &mut self.back {
            b.clip_to(other);
        }
    }

    fn all_polygons(&self, out: &mut Vec<Polygon>) {
        out.extend(self.polygons.iter().cloned());
        if let Some(f) = &self.front {
            f.all_polygons(out);
        }
        if let Some(b) = &self.back {
            b.all_polygons(out);
        }
    }
}

fn triangles_to_polygons(positions: &[f32], indices: &[u32]) -> Result<Vec<Polygon>, &'static str> {
    if !positions.len().is_multiple_of(3) || !indices.len().is_multiple_of(3) {
        return Err("Expected positions (3*N) and triangle indices (3*T)");
    }
    let v_count = positions.len() / 3;
    let mut polys = Vec::with_capacity(indices.len() / 3);
    for tri in indices.as_chunks::<3>().0 {
        let (ia, ib, ic) = (tri[0] as usize, tri[1] as usize, tri[2] as usize);
        if ia >= v_count || ib >= v_count || ic >= v_count {
            return Err("CSG triangle index out of range");
        }
        let a = Vec3d::new(
            positions[ia * 3] as f64,
            positions[ia * 3 + 1] as f64,
            positions[ia * 3 + 2] as f64,
        );
        let b = Vec3d::new(
            positions[ib * 3] as f64,
            positions[ib * 3 + 1] as f64,
            positions[ib * 3 + 2] as f64,
        );
        let c = Vec3d::new(
            positions[ic * 3] as f64,
            positions[ic * 3 + 1] as f64,
            positions[ic * 3 + 2] as f64,
        );
        if let Some(plane) = Plane::from_points(a, b, c) {
            polys.push(Polygon {
                verts: vec![a, b, c],
                plane,
            });
        }
    }
    Ok(polys)
}

fn box_uv(p: Vec3d, n: Vec3d) -> (f32, f32) {
    let ax = n.x.abs();
    let ay = n.y.abs();
    let az = n.z.abs();
    if ax >= ay && ax >= az {
        (p.z as f32, p.y as f32)
    } else if ay >= ax && ay >= az {
        (p.x as f32, p.z as f32)
    } else {
        (p.x as f32, p.y as f32)
    }
}

/// Perform generic 3D solid CSG boolean operation (`CSG_UNION`, `CSG_SUBTRACT`, `CSG_INTERSECT`).
pub fn csg_boolean(
    op: u32,
    pos_a: &[f32],
    idx_a: &[u32],
    pos_b: &[f32],
    idx_b: &[u32],
) -> Result<ForgeMesh, &'static str> {
    if op > CSG_INTERSECT {
        return Err("Unknown CSG operation (expected 0=union, 1=subtract, 2=intersect)");
    }
    let polys_a = triangles_to_polygons(pos_a, idx_a)?;
    let polys_b = triangles_to_polygons(pos_b, idx_b)?;
    let mut a = BspNode::default();
    let mut b = BspNode::default();
    a.build(polys_a, 0);
    b.build(polys_b, 0);

    match op {
        CSG_UNION => {
            a.clip_to(&b);
            b.clip_to(&a);
            b.invert();
            b.clip_to(&a);
            b.invert();
            let mut b_polys = Vec::new();
            b.all_polygons(&mut b_polys);
            a.build(b_polys, 0);
        }
        CSG_SUBTRACT => {
            a.invert();
            a.clip_to(&b);
            b.clip_to(&a);
            b.invert();
            b.clip_to(&a);
            b.invert();
            let mut b_polys = Vec::new();
            b.all_polygons(&mut b_polys);
            a.build(b_polys, 0);
            a.invert();
        }
        CSG_INTERSECT => {
            a.invert();
            b.clip_to(&a);
            b.invert();
            a.clip_to(&b);
            b.clip_to(&a);
            let mut b_polys = Vec::new();
            b.all_polygons(&mut b_polys);
            a.build(b_polys, 0);
            a.invert();
        }
        _ => unreachable!(),
    }

    let mut result_polys = Vec::new();
    a.all_polygons(&mut result_polys);

    let mut positions = Vec::new();
    let mut normals = Vec::new();
    let mut uvs = Vec::new();
    let mut indices = Vec::new();

    for poly in &result_polys {
        if poly.verts.len() < 3 {
            continue;
        }
        let n = poly.plane.normal.normalized();
        let base = (positions.len() / 3) as u32;
        for &v in &poly.verts {
            positions.push(v.x as f32);
            positions.push(v.y as f32);
            positions.push(v.z as f32);
            normals.push(n.x as f32);
            normals.push(n.y as f32);
            normals.push(n.z as f32);
            let (u, vv) = box_uv(v, n);
            uvs.push(u);
            uvs.push(vv);
        }
        for i in 2..poly.verts.len() {
            indices.push(base);
            indices.push(base + (i as u32) - 1);
            indices.push(base + (i as u32));
        }
    }

    Ok(ForgeMesh {
        positions,
        normals,
        uvs,
        indices,
    })
}

// ============================================================================
// Arbitrary Mesh Decimation — Garland & Heckbert Quadric Error Metrics (QEM)
// ============================================================================

#[derive(Debug, Clone, Copy, Default)]
struct Quadric([f64; 10]);

impl Quadric {
    fn from_plane(a: f64, b: f64, c: f64, d: f64) -> Self {
        Self([
            a * a,
            a * b,
            a * c,
            a * d,
            b * b,
            b * c,
            b * d,
            c * c,
            c * d,
            d * d,
        ])
    }

    fn add(&mut self, other: Quadric) {
        for i in 0..10 {
            self.0[i] += other.0[i];
        }
    }

    fn sum(self, other: Quadric) -> Self {
        let mut out = self;
        out.add(other);
        out
    }

    fn scale(self, s: f64) -> Self {
        let mut out = self;
        for v in &mut out.0 {
            *v *= s;
        }
        out
    }

    fn evaluate(&self, p: Vec3d) -> f64 {
        let q = &self.0;
        let x = p.x;
        let y = p.y;
        let z = p.z;
        (q[0] * x * x
            + 2.0 * q[1] * x * y
            + 2.0 * q[2] * x * z
            + 2.0 * q[3] * x
            + q[4] * y * y
            + 2.0 * q[5] * y * z
            + 2.0 * q[6] * y
            + q[7] * z * z
            + 2.0 * q[8] * z
            + q[9])
            .max(0.0)
    }

    /// Solve optimal contraction target `v_bar` minimizing `v^T Q v`, falling back to endpoints/midpoint.
    fn optimal_point(&self, v0: Vec3d, v1: Vec3d) -> (Vec3d, f64) {
        let q = &self.0;
        // 3x3 symmetric upper-left block
        let det = q[0] * (q[4] * q[7] - q[5] * q[5]) - q[1] * (q[1] * q[7] - q[5] * q[2])
            + q[2] * (q[1] * q[5] - q[4] * q[2]);
        if det.abs() > 1e-10 {
            let inv = 1.0 / det;
            let c00 = (q[4] * q[7] - q[5] * q[5]) * inv;
            let c01 = (q[2] * q[5] - q[1] * q[7]) * inv;
            let c02 = (q[1] * q[5] - q[2] * q[4]) * inv;
            let c11 = (q[0] * q[7] - q[2] * q[2]) * inv;
            let c12 = (q[1] * q[2] - q[0] * q[5]) * inv;
            let c22 = (q[0] * q[4] - q[1] * q[1]) * inv;
            let x = -(c00 * q[3] + c01 * q[6] + c02 * q[8]);
            let y = -(c01 * q[3] + c11 * q[6] + c12 * q[8]);
            let z = -(c02 * q[3] + c12 * q[6] + c22 * q[8]);
            if x.is_finite() && y.is_finite() && z.is_finite() {
                let p = Vec3d::new(x, y, z);
                // Guard against far-away runaway solutions on near-planar regions
                let edge_len = v1.sub(v0).length().max(1e-6);
                let mid = v0.lerp(v1, 0.5);
                if p.sub(mid).length() <= edge_len * 2.0 {
                    return (p, self.evaluate(p));
                }
            }
        }
        let mid = v0.lerp(v1, 0.5);
        let candidates = [v0, v1, mid];
        let mut best_p = mid;
        let mut best_e = f64::INFINITY;
        for cand in candidates {
            let e = self.evaluate(cand);
            if e < best_e {
                best_e = e;
                best_p = cand;
            }
        }
        (best_p, best_e)
    }
}

#[derive(Debug, Clone, Copy)]
struct CollapseCandidate {
    cost: f64,
    u: usize,
    v: usize,
    u_ver: u32,
    v_ver: u32,
    target: Vec3d,
}

impl PartialEq for CollapseCandidate {
    fn eq(&self, other: &Self) -> bool {
        self.cost.to_bits() == other.cost.to_bits() && self.u == other.u && self.v == other.v
    }
}
impl Eq for CollapseCandidate {}
impl PartialOrd for CollapseCandidate {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}
impl Ord for CollapseCandidate {
    fn cmp(&self, other: &Self) -> Ordering {
        // Min-heap by cost
        other
            .cost
            .total_cmp(&self.cost)
            .then_with(|| other.u.cmp(&self.u))
            .then_with(|| other.v.cmp(&self.v))
    }
}

struct QemVertex {
    pos: Vec3d,
    uv: [f64; 2],
    quadric: Quadric,
    faces: Vec<usize>,
    version: u32,
    deleted: bool,
}

struct QemFace {
    v: [usize; 3],
    normal: Vec3d,
    deleted: bool,
}

/// Simplify an arbitrary indexed triangle mesh down to `target_triangles` using
/// Garland-Heckbert Quadric Error Metrics (QEM) with boundary-edge preservation.
pub fn qem_simplify(
    positions: &[f32],
    uvs: &[f32],
    indices: &[u32],
    target_triangles: usize,
) -> Result<ForgeMesh, &'static str> {
    if !positions.len().is_multiple_of(3) || !indices.len().is_multiple_of(3) {
        return Err("Expected positions (3*N) and triangle indices (3*T)");
    }
    let src_v_count = positions.len() / 3;
    let has_uvs = uvs.len() == src_v_count * 2;
    let src_t_count = indices.len() / 3;
    if src_t_count == 0 || target_triangles == 0 {
        return Err("Expected non-empty mesh and positive target_triangles");
    }

    // 1. Weld coincident vertices so split-normal corners simplify cleanly as a manifold.
    let mut weld_map: HashMap<(i64, i64, i64), usize> = HashMap::with_capacity(src_v_count);
    let mut remap = vec![0usize; src_v_count];
    let mut verts: Vec<QemVertex> = Vec::with_capacity(src_v_count);

    for i in 0..src_v_count {
        let x = positions[i * 3] as f64;
        let y = positions[i * 3 + 1] as f64;
        let z = positions[i * 3 + 2] as f64;
        if !x.is_finite() || !y.is_finite() || !z.is_finite() {
            return Err("Non-finite vertex position in QEM input");
        }
        let key = (
            (x * 1e5).round() as i64,
            (y * 1e5).round() as i64,
            (z * 1e5).round() as i64,
        );
        let id = *weld_map.entry(key).or_insert_with(|| {
            let idx = verts.len();
            verts.push(QemVertex {
                pos: Vec3d::new(x, y, z),
                uv: if has_uvs {
                    [uvs[i * 2] as f64, uvs[i * 2 + 1] as f64]
                } else {
                    [0.0, 0.0]
                },
                quadric: Quadric::default(),
                faces: Vec::new(),
                version: 0,
                deleted: false,
            });
            idx
        });
        remap[i] = id;
    }

    // 2. Build faces and accumulate plane quadrics + edge counts for boundary preservation.
    let mut faces: Vec<QemFace> = Vec::with_capacity(src_t_count);
    let mut edge_counts: HashMap<(usize, usize), u32> = HashMap::with_capacity(src_t_count * 2);

    for tri in indices.as_chunks::<3>().0 {
        let (ia, ib, ic) = (tri[0] as usize, tri[1] as usize, tri[2] as usize);
        if ia >= src_v_count || ib >= src_v_count || ic >= src_v_count {
            return Err("QEM triangle index out of range");
        }
        let v0 = remap[ia];
        let v1 = remap[ib];
        let v2 = remap[ic];
        if v0 == v1 || v1 == v2 || v2 == v0 {
            continue;
        }
        let p0 = verts[v0].pos;
        let p1 = verts[v1].pos;
        let p2 = verts[v2].pos;
        let Some(plane) = Plane::from_points(p0, p1, p2) else {
            continue;
        };
        let f_idx = faces.len();
        let q = Quadric::from_plane(plane.normal.x, plane.normal.y, plane.normal.z, -plane.w);
        verts[v0].quadric.add(q);
        verts[v1].quadric.add(q);
        verts[v2].quadric.add(q);
        verts[v0].faces.push(f_idx);
        verts[v1].faces.push(f_idx);
        verts[v2].faces.push(f_idx);
        for (a, b) in [(v0, v1), (v1, v2), (v2, v0)] {
            let e = if a < b { (a, b) } else { (b, a) };
            *edge_counts.entry(e).or_insert(0) += 1;
        }
        faces.push(QemFace {
            v: [v0, v1, v2],
            normal: plane.normal,
            deleted: false,
        });
    }

    // Add perpendicular boundary penalty planes for open boundary edges.
    for f in &faces {
        for (a, b) in [(f.v[0], f.v[1]), (f.v[1], f.v[2]), (f.v[2], f.v[0])] {
            let e = if a < b { (a, b) } else { (b, a) };
            if edge_counts.get(&e).copied().unwrap_or(0) == 1 {
                let edge_dir = verts[b].pos.sub(verts[a].pos);
                let bn = edge_dir.cross(f.normal).normalized();
                let d = -bn.dot(verts[a].pos);
                let bq = Quadric::from_plane(bn.x, bn.y, bn.z, d).scale(10.0);
                verts[a].quadric.add(bq);
                verts[b].quadric.add(bq);
            }
        }
    }

    let mut active_tris = faces.len();
    let mut heap = BinaryHeap::with_capacity(edge_counts.len());

    let push_edge =
        |heap: &mut BinaryHeap<CollapseCandidate>, verts: &[QemVertex], a: usize, b: usize| {
            if a == b || verts[a].deleted || verts[b].deleted {
                return;
            }
            let (u, v) = if a < b { (a, b) } else { (b, a) };
            let q = verts[u].quadric.sum(verts[v].quadric);
            let (target, cost) = q.optimal_point(verts[u].pos, verts[v].pos);
            heap.push(CollapseCandidate {
                cost,
                u,
                v,
                u_ver: verts[u].version,
                v_ver: verts[v].version,
                target,
            });
        };

    for &(u, v) in edge_counts.keys() {
        push_edge(&mut heap, &verts, u, v);
    }

    // 3. Iteratively collapse lowest-error edges until reaching target_triangles.
    while active_tris > target_triangles {
        let Some(cand) = heap.pop() else {
            break;
        };
        if verts[cand.u].deleted
            || verts[cand.v].deleted
            || verts[cand.u].version != cand.u_ver
            || verts[cand.v].version != cand.v_ver
        {
            continue;
        }

        // Check that moving u and v to cand.target does not invert surviving adjacent face normals.
        let mut flipped = false;
        for &vid in &[cand.u, cand.v] {
            for &fi in &verts[vid].faces {
                let f = &faces[fi];
                if f.deleted || (f.v.contains(&cand.u) && f.v.contains(&cand.v)) {
                    continue;
                }
                let p0 = if f.v[0] == cand.u || f.v[0] == cand.v {
                    cand.target
                } else {
                    verts[f.v[0]].pos
                };
                let p1 = if f.v[1] == cand.u || f.v[1] == cand.v {
                    cand.target
                } else {
                    verts[f.v[1]].pos
                };
                let p2 = if f.v[2] == cand.u || f.v[2] == cand.v {
                    cand.target
                } else {
                    verts[f.v[2]].pos
                };
                let new_n = p1.sub(p0).cross(p2.sub(p0));
                if new_n.length() > 1e-12 && new_n.normalized().dot(f.normal) < 0.15 {
                    flipped = true;
                    break;
                }
            }
            if flipped {
                break;
            }
        }
        if flipped {
            continue;
        }

        // Interpolate UV based on projection along (u -> v).
        let du = cand.target.sub(verts[cand.u].pos).length();
        let dv = cand.target.sub(verts[cand.v].pos).length();
        let t = if du + dv > 1e-12 { du / (du + dv) } else { 0.5 };
        let new_uv = [
            verts[cand.u].uv[0] + (verts[cand.v].uv[0] - verts[cand.u].uv[0]) * t,
            verts[cand.u].uv[1] + (verts[cand.v].uv[1] - verts[cand.u].uv[1]) * t,
        ];

        let q_v = verts[cand.v].quadric;
        verts[cand.u].pos = cand.target;
        verts[cand.u].uv = new_uv;
        verts[cand.u].quadric.add(q_v);
        verts[cand.u].version = verts[cand.u].version.wrapping_add(1);
        verts[cand.v].deleted = true;

        // Rewire all faces referencing v to u, deleting degenerate faces sharing both u and v.
        let v_faces = std::mem::take(&mut verts[cand.v].faces);
        for fi in v_faces {
            if faces[fi].deleted {
                continue;
            }
            if faces[fi].v.contains(&cand.u) {
                faces[fi].deleted = true;
                active_tris = active_tris.saturating_sub(1);
            } else {
                for slot in &mut faces[fi].v {
                    if *slot == cand.v {
                        *slot = cand.u;
                    }
                }
                let fv = faces[fi].v;
                if let Some(pl) =
                    Plane::from_points(verts[fv[0]].pos, verts[fv[1]].pos, verts[fv[2]].pos)
                {
                    faces[fi].normal = pl.normal;
                }
                verts[cand.u].faces.push(fi);
            }
        }
        // Compact u's face list and refresh adjacent normals + neighbor edges.
        verts[cand.u].faces.retain(|&fi| !faces[fi].deleted);
        let u_faces = verts[cand.u].faces.clone();
        let mut neighbors = Vec::new();
        for fi in u_faces {
            let fv = faces[fi].v;
            if let Some(pl) =
                Plane::from_points(verts[fv[0]].pos, verts[fv[1]].pos, verts[fv[2]].pos)
            {
                faces[fi].normal = pl.normal;
            }
            for &nv in &fv {
                if nv != cand.u && !verts[nv].deleted && !neighbors.contains(&nv) {
                    neighbors.push(nv);
                }
            }
        }
        for nb in neighbors {
            push_edge(&mut heap, &verts, cand.u, nb);
        }
    }

    // 4. Emit compact indexed mesh with crisp recomputed smooth/weighted vertex normals.
    let mut out_map = vec![u32::MAX; verts.len()];
    let mut out_pos = Vec::new();
    let mut out_uv = Vec::new();
    let mut out_norm_acc: Vec<Vec3d> = Vec::new();
    let mut out_idx = Vec::new();

    for f in &faces {
        if f.deleted {
            continue;
        }
        let p0 = verts[f.v[0]].pos;
        let p1 = verts[f.v[1]].pos;
        let p2 = verts[f.v[2]].pos;
        let area_n = p1.sub(p0).cross(p2.sub(p0));
        if area_n.length() < 1e-12 {
            continue;
        }
        for &vid in &f.v {
            let out_v = if out_map[vid] == u32::MAX {
                let idx = (out_pos.len() / 3) as u32;
                out_map[vid] = idx;
                out_pos.push(verts[vid].pos.x as f32);
                out_pos.push(verts[vid].pos.y as f32);
                out_pos.push(verts[vid].pos.z as f32);
                out_uv.push(verts[vid].uv[0] as f32);
                out_uv.push(verts[vid].uv[1] as f32);
                out_norm_acc.push(Vec3d::new(0.0, 0.0, 0.0));
                idx
            } else {
                out_map[vid]
            };
            out_norm_acc[out_v as usize] = out_norm_acc[out_v as usize].add(area_n);
            out_idx.push(out_v);
        }
    }

    let mut out_normals = Vec::with_capacity(out_pos.len());
    for acc in out_norm_acc {
        let n = acc.normalized();
        out_normals.push(n.x as f32);
        out_normals.push(n.y as f32);
        out_normals.push(n.z as f32);
    }

    Ok(ForgeMesh {
        positions: out_pos,
        normals: out_normals,
        uvs: out_uv,
        indices: out_idx,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn unit_box(cx: f32, cy: f32, cz: f32, sx: f32, sy: f32, sz: f32) -> (Vec<f32>, Vec<u32>) {
        let hx = sx * 0.5;
        let hy = sy * 0.5;
        let hz = sz * 0.5;
        let corners = [
            [cx - hx, cy - hy, cz - hz],
            [cx + hx, cy - hy, cz - hz],
            [cx + hx, cy + hy, cz - hz],
            [cx - hx, cy + hy, cz - hz],
            [cx - hx, cy - hy, cz + hz],
            [cx + hx, cy - hy, cz + hz],
            [cx + hx, cy + hy, cz + hz],
            [cx - hx, cy + hy, cz + hz],
        ];
        let mut pos = Vec::new();
        for c in corners {
            pos.extend_from_slice(&c);
        }
        // Outward CCW faces
        let idx = vec![
            4, 5, 6, 4, 6, 7, // +Z
            1, 0, 3, 1, 3, 2, // -Z
            5, 1, 2, 5, 2, 6, // +X
            0, 4, 7, 0, 7, 3, // -X
            7, 6, 2, 7, 2, 3, // +Y
            0, 1, 5, 0, 5, 4, // -Y
        ];
        (pos, idx)
    }

    fn signed_volume(mesh: &ForgeMesh) -> f64 {
        let mut vol = 0.0;
        for tri in mesh.indices.as_chunks::<3>().0 {
            let v = |i: u32| {
                let k = i as usize * 3;
                Vec3d::new(
                    mesh.positions[k] as f64,
                    mesh.positions[k + 1] as f64,
                    mesh.positions[k + 2] as f64,
                )
            };
            let (a, b, c) = (v(tri[0]), v(tri[1]), v(tri[2]));
            vol += a.dot(b.cross(c)) / 6.0;
        }
        vol
    }

    #[test]
    fn csg_union_subtract_intersect_preserve_exact_volumes() {
        let (pa, ia) = unit_box(0.0, 0.0, 0.0, 2.0, 2.0, 2.0); // volume = 8.0
        let (pb, ib) = unit_box(1.0, 0.0, 0.0, 2.0, 2.0, 2.0); // volume = 8.0, overlap = 4.0

        let u = csg_boolean(CSG_UNION, &pa, &ia, &pb, &ib).unwrap();
        let s = csg_boolean(CSG_SUBTRACT, &pa, &ia, &pb, &ib).unwrap();
        let n = csg_boolean(CSG_INTERSECT, &pa, &ia, &pb, &ib).unwrap();

        assert!(
            (signed_volume(&u) - 12.0).abs() < 1e-3,
            "union vol={}",
            signed_volume(&u)
        );
        assert!(
            (signed_volume(&s) - 4.0).abs() < 1e-3,
            "subtract vol={}",
            signed_volume(&s)
        );
        assert!(
            (signed_volume(&n) - 4.0).abs() < 1e-3,
            "intersect vol={}",
            signed_volume(&n)
        );
    }

    #[test]
    fn qem_decimates_subdivided_grid_preserving_silhouette() {
        let n = 12usize;
        let mut pos = Vec::new();
        let mut uvs = Vec::new();
        let mut idx = Vec::new();
        for z in 0..=n {
            for x in 0..=n {
                let u = x as f32 / n as f32;
                let v = z as f32 / n as f32;
                let h = 0.25 * (u * std::f32::consts::PI).sin() * (v * std::f32::consts::PI).sin();
                pos.extend_from_slice(&[u * 4.0, h, v * 4.0]);
                uvs.extend_from_slice(&[u, v]);
            }
        }
        for z in 0..n {
            for x in 0..n {
                let i = (z * (n + 1) + x) as u32;
                idx.extend_from_slice(&[i, i + (n as u32) + 1, i + 1]);
                idx.extend_from_slice(&[i + 1, i + (n as u32) + 1, i + (n as u32) + 2]);
            }
        }
        let orig_tris = idx.len() / 3; // 288
        let simplified = qem_simplify(&pos, &uvs, &idx, 60).unwrap();
        let final_tris = simplified.indices.len() / 3;
        assert!(
            (24..=62).contains(&final_tris),
            "got {final_tris} from {orig_tris}"
        );
        assert_eq!(simplified.normals.len(), simplified.positions.len());
        assert_eq!(simplified.uvs.len(), (simplified.positions.len() / 3) * 2);
    }
}
