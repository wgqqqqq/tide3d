// L1 Procedural Geometry Builder.
// Fluent parametric mesh construction outputting standard @tide3d/three BufferGeometry.
import {
  Box3,
  BufferGeometry,
  CylinderGeometry,
  Float32BufferAttribute,
  Matrix3,
  Matrix4,
  Vector3,
} from '@tide3d/three';

function assertPositive(value, name) {
  if (!Number.isFinite(value) || value <= 0)
    throw RangeError(`Expected positive finite ${name}`);
}

class MeshAccumulator {
  positions = [];
  normals = [];
  uvs = [];
  indices = [];

  addQuad(p0, p1, p2, p3, uv0, uv1, uv2, uv3, normal = null) {
    const base = this.positions.length / 3;
    let nx, ny, nz;
    if (normal) {
      [nx, ny, nz] = normal;
    } else {
      const ax = p1[0] - p0[0],
        ay = p1[1] - p0[1],
        az = p1[2] - p0[2];
      const bx = p3[0] - p0[0],
        by = p3[1] - p0[1],
        bz = p3[2] - p0[2];
      nx = ay * bz - az * by;
      ny = az * bx - ax * bz;
      nz = ax * by - ay * bx;
      const len = Math.hypot(nx, ny, nz) || 1;
      nx /= len;
      ny /= len;
      nz /= len;
    }
    const pts = [p0, p1, p2, p3];
    const coords = [uv0, uv1, uv2, uv3];
    for (let i = 0; i < 4; i++) {
      this.positions.push(pts[i][0], pts[i][1], pts[i][2]);
      this.normals.push(nx, ny, nz);
      this.uvs.push(coords[i][0], coords[i][1]);
    }
    this.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }

  addTri(p0, p1, p2, uv0, uv1, uv2, normal = null) {
    const base = this.positions.length / 3;
    let nx, ny, nz;
    if (normal) {
      [nx, ny, nz] = normal;
    } else {
      const ax = p1[0] - p0[0],
        ay = p1[1] - p0[1],
        az = p1[2] - p0[2];
      const bx = p2[0] - p0[0],
        by = p2[1] - p0[1],
        bz = p2[2] - p0[2];
      nx = ay * bz - az * by;
      ny = az * bx - ax * bz;
      nz = ax * by - ay * bx;
      const len = Math.hypot(nx, ny, nz) || 1;
      nx /= len;
      ny /= len;
      nz /= len;
    }
    const pts = [p0, p1, p2];
    const coords = [uv0, uv1, uv2];
    for (let i = 0; i < 3; i++) {
      this.positions.push(pts[i][0], pts[i][1], pts[i][2]);
      this.normals.push(nx, ny, nz);
      this.uvs.push(coords[i][0], coords[i][1]);
    }
    this.indices.push(base, base + 1, base + 2);
  }

  appendGeometry(geo) {
    const pos = geo.attributes.position;
    if (!pos) throw TypeError('Geometry missing position attribute');
    if (!geo.attributes.normal) geo.computeVertexNormals();
    const norm = geo.attributes.normal;
    const uv = geo.attributes.uv;
    const base = this.positions.length / 3;
    for (let i = 0; i < pos.count; i++) {
      this.positions.push(pos.getX(i), pos.getY(i), pos.getZ(i));
      this.normals.push(norm.getX(i), norm.getY(i), norm.getZ(i));
      this.uvs.push(uv ? uv.getX(i) : 0, uv ? uv.getY(i) : 0);
    }
    const idx = geo.index;
    if (idx) {
      for (let i = 0; i < idx.count; i++) this.indices.push(base + idx.getX(i));
    } else {
      for (let i = 0; i < pos.count; i++) this.indices.push(base + i);
    }
  }

  toBufferGeometry() {
    const geo = new BufferGeometry();
    geo.setAttribute('position', new Float32BufferAttribute(this.positions, 3));
    geo.setAttribute('normal', new Float32BufferAttribute(this.normals, 3));
    geo.setAttribute('uv', new Float32BufferAttribute(this.uvs, 2));
    geo.setIndex(this.indices);
    geo.computeBoundingBox();
    geo.computeBoundingSphere();
    return geo;
  }
}

// Build a crisp 26-face beveled box (6 main inset faces + 12 45-deg edge chamfers + 8 corner chamfers).
function buildBeveledBox(w, h, d, bevel) {
  const b = Math.min(bevel, w * 0.45, h * 0.45, d * 0.45);
  const hx = w / 2,
    hy = h / 2,
    hz = d / 2;
  const ix = hx - b,
    iy = hy - b,
    iz = hz - b;
  const acc = new MeshAccumulator();
  const s2 = Math.SQRT1_2;
  const s3 = 1 / Math.sqrt(3);

  // UV helper: world-proportional mapping in [0, 1] per face extent.
  const fuv = (u, v, spanU, spanV) => [(u + spanU / 2) / (spanU || 1), (v + spanV / 2) / (spanV || 1)];

  // 6 main faces (CCW outward)
  // +Z (front)
  acc.addQuad(
    [-ix, -iy, hz], [ix, -iy, hz], [ix, iy, hz], [-ix, iy, hz],
    fuv(-ix, -iy, w, h), fuv(ix, -iy, w, h), fuv(ix, iy, w, h), fuv(-ix, iy, w, h),
    [0, 0, 1],
  );
  // -Z (back)
  acc.addQuad(
    [ix, -iy, -hz], [-ix, -iy, -hz], [-ix, iy, -hz], [ix, iy, -hz],
    fuv(-ix, -iy, w, h), fuv(ix, -iy, w, h), fuv(ix, iy, w, h), fuv(-ix, iy, w, h),
    [0, 0, -1],
  );
  // +X (right)
  acc.addQuad(
    [hx, -iy, iz], [hx, -iy, -iz], [hx, iy, -iz], [hx, iy, iz],
    fuv(-iz, -iy, d, h), fuv(iz, -iy, d, h), fuv(iz, iy, d, h), fuv(-iz, iy, d, h),
    [1, 0, 0],
  );
  // -X (left)
  acc.addQuad(
    [-hx, -iy, -iz], [-hx, -iy, iz], [-hx, iy, iz], [-hx, iy, -iz],
    fuv(-iz, -iy, d, h), fuv(iz, -iy, d, h), fuv(iz, iy, d, h), fuv(-iz, iy, d, h),
    [-1, 0, 0],
  );
  // +Y (top)
  acc.addQuad(
    [-ix, hy, iz], [ix, hy, iz], [ix, hy, -iz], [-ix, hy, -iz],
    fuv(-ix, -iz, w, d), fuv(ix, -iz, w, d), fuv(ix, iz, w, d), fuv(-ix, iz, w, d),
    [0, 1, 0],
  );
  // -Y (bottom)
  acc.addQuad(
    [-ix, -hy, -iz], [ix, -hy, -iz], [ix, -hy, iz], [-ix, -hy, iz],
    fuv(-ix, -iz, w, d), fuv(ix, -iz, w, d), fuv(ix, iz, w, d), fuv(-ix, iz, w, d),
    [0, -1, 0],
  );

  if (b > 1e-6) {
    // 4 edges along X (top-front, top-back, bottom-front, bottom-back)
    const uvStrip = [[0, 0], [1, 0], [1, 0.04], [0, 0.04]];
    acc.addQuad([-ix, iy, hz], [ix, iy, hz], [ix, hy, iz], [-ix, hy, iz], ...uvStrip, [0, s2, s2]);
    acc.addQuad([ix, iy, -hz], [-ix, iy, -hz], [-ix, hy, -iz], [ix, hy, -iz], ...uvStrip, [0, s2, -s2]);
    acc.addQuad([-ix, -hy, iz], [ix, -hy, iz], [ix, -iy, hz], [-ix, -iy, hz], ...uvStrip, [0, -s2, s2]);
    acc.addQuad([ix, -hy, -iz], [-ix, -hy, -iz], [-ix, -iy, -hz], [ix, -iy, -hz], ...uvStrip, [0, -s2, -s2]);

    // 4 edges along Z (top-right, top-left, bottom-right, bottom-left)
    acc.addQuad([hx, iy, iz], [hx, iy, -iz], [ix, hy, -iz], [ix, hy, iz], ...uvStrip, [s2, s2, 0]);
    acc.addQuad([-hx, iy, -iz], [-hx, iy, iz], [-ix, hy, iz], [-ix, hy, -iz], ...uvStrip, [-s2, s2, 0]);
    acc.addQuad([ix, -hy, iz], [ix, -hy, -iz], [hx, -iy, -iz], [hx, -iy, iz], ...uvStrip, [s2, -s2, 0]);
    acc.addQuad([-ix, -hy, -iz], [-ix, -hy, iz], [-hx, -iy, iz], [-hx, -iy, -iz], ...uvStrip, [-s2, -s2, 0]);

    // 4 edges along Y (front-right, front-left, back-right, back-left)
    acc.addQuad([ix, -iy, hz], [hx, -iy, iz], [hx, iy, iz], [ix, iy, hz], ...uvStrip, [s2, 0, s2]);
    acc.addQuad([-hx, -iy, iz], [-ix, -iy, hz], [-ix, iy, hz], [-hx, iy, iz], ...uvStrip, [-s2, 0, s2]);
    acc.addQuad([hx, -iy, -iz], [ix, -iy, -hz], [ix, iy, -hz], [hx, iy, -iz], ...uvStrip, [s2, 0, -s2]);
    acc.addQuad([-ix, -iy, -hz], [-hx, -iy, -iz], [-hx, iy, -iz], [-ix, iy, -hz], ...uvStrip, [-s2, 0, -s2]);

    // 8 corner triangles
    const uvTri = [[0, 0], [0.04, 0], [0.02, 0.04]];
    const corners = [
      [1, 1, 1], [-1, 1, 1], [1, 1, -1], [-1, 1, -1],
      [1, -1, 1], [-1, -1, 1], [1, -1, -1], [-1, -1, -1],
    ];
    for (const [sx, sy, sz] of corners) {
      const px = [sx * hx, sy * iy, sz * iz];
      const py = [sx * ix, sy * hy, sz * iz];
      const pz = [sx * ix, sy * iy, sz * hz];
      const n = [sx * s3, sy * s3, sz * s3];
      // Ensure outward winding via determinant sign.
      if (sx * sy * sz > 0) acc.addTri(px, py, pz, ...uvTri, n);
      else acc.addTri(px, pz, py, ...uvTri, n);
    }
  }
  return acc;
}

// Build a real 3D trapezoidal corrugated steel panel centered at origin.
// Width along X, Height along Y, base thickness along Z; ribs run vertically (along Y) and repeat along X.
function buildCorrugatedPanel(
  width,
  height,
  thickness,
  {
    spacing = 0.24,
    depth = 0.036,
    ridgeRatio = 0.36,
    slopeRatio = 0.16,
    margin = 0.06,
    bothSides = true,
  } = {},
) {
  assertPositive(spacing, 'corrugate spacing');
  assertPositive(depth, 'corrugate depth');
  const usable = Math.max(spacing, width - 2 * margin);
  const count = Math.max(1, Math.floor(usable / spacing));
  const actualSpacing = usable / count;
  const actualMargin = (width - count * actualSpacing) / 2;

  // Build 1D profile pairs: [x, zOffset] from -width/2 to +width/2.
  const pts = [];
  const x0 = -width / 2;
  const halfT = thickness / 2;
  pts.push([x0, 0]);
  if (actualMargin > 1e-5) pts.push([x0 + actualMargin, 0]);

  const valleyRatio = Math.max(0.05, 1 - ridgeRatio - 2 * slopeRatio);
  const halfValley = valleyRatio * 0.5;
  for (let i = 0; i < count; i++) {
    const base = x0 + actualMargin + i * actualSpacing;
    const xA = base + halfValley * actualSpacing;
    const xB = xA + slopeRatio * actualSpacing;
    const xC = xB + ridgeRatio * actualSpacing;
    const xD = xC + slopeRatio * actualSpacing;
    pts.push([xA, 0], [xB, depth], [xC, depth], [xD, 0]);
  }
  pts.push([width / 2, 0]);

  const acc = new MeshAccumulator();
  const hy = height / 2;

  // Compute cumulative arc length for clean non-stretched UVs along X.
  const arc = [0];
  for (let i = 1; i < pts.length; i++) {
    arc.push(arc[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  }
  const totalArc = arc[arc.length - 1] || 1;

  // Front corrugated surface (+Z)
  for (let i = 0; i < pts.length - 1; i++) {
    const [ax, az] = pts[i];
    const [bx, bz] = pts[i + 1];
    if (Math.hypot(bx - ax, bz - az) < 1e-6) continue;
    const u0 = arc[i] / totalArc;
    const u1 = arc[i + 1] / totalArc;
    acc.addQuad(
      [ax, -hy, halfT + az],
      [bx, -hy, halfT + bz],
      [bx, hy, halfT + bz],
      [ax, hy, halfT + az],
      [u0, 0],
      [u1, 0],
      [u1, 1],
      [u0, 1],
    );
  }

  // Back surface (-Z): follows corrugation when bothSides (stamped sheet), or flat backing.
  for (let i = 0; i < pts.length - 1; i++) {
    const [ax, az] = pts[i];
    const [bx, bz] = pts[i + 1];
    if (Math.hypot(bx - ax, bz - az) < 1e-6) continue;
    const zbA = bothSides ? -halfT + az : -halfT;
    const zbB = bothSides ? -halfT + bz : -halfT;
    const u0 = 1 - arc[i + 1] / totalArc;
    const u1 = 1 - arc[i] / totalArc;
    acc.addQuad(
      [bx, -hy, zbB],
      [ax, -hy, zbA],
      [ax, hy, zbA],
      [bx, hy, zbB],
      [u0, 0],
      [u1, 0],
      [u1, 1],
      [u0, 1],
    );

    // Top (+Y) & bottom (-Y) caps closing the corrugated ribbon
    acc.addQuad(
      [ax, hy, halfT + az],
      [bx, hy, halfT + bz],
      [bx, hy, zbB],
      [ax, hy, zbA],
      [u0, 0],
      [u1, 0],
      [u1, 0.05],
      [u0, 0.05],
      [0, 1, 0],
    );
    acc.addQuad(
      [bx, -hy, halfT + bz],
      [ax, -hy, halfT + az],
      [ax, -hy, zbA],
      [bx, -hy, zbB],
      [u0, 0],
      [u1, 0],
      [u1, 0.05],
      [u0, 0.05],
      [0, -1, 0],
    );
  }

  // End caps (-X and +X)
  acc.addQuad(
    [-width / 2, -hy, -halfT],
    [-width / 2, -hy, halfT],
    [-width / 2, hy, halfT],
    [-width / 2, hy, -halfT],
    [0, 0], [0.05, 0], [0.05, 1], [0, 1],
    [-1, 0, 0],
  );
  acc.addQuad(
    [width / 2, -hy, halfT],
    [width / 2, -hy, -halfT],
    [width / 2, hy, -halfT],
    [width / 2, hy, halfT],
    [0, 0], [0.05, 0], [0.05, 1], [0, 1],
    [1, 0, 0],
  );

  return acc;
}

// Extrude a closed CCW 2D polygon along Z (centered on [-length/2, +length/2]).
function buildExtrudedProfile(points2D, length, { capStart = true, capEnd = true } = {}) {
  if (!Array.isArray(points2D) || points2D.length < 3)
    throw RangeError('Expected at least 3 2D profile points');
  assertPositive(length, 'extrude length');
  const acc = new MeshAccumulator();
  const hz = length / 2;

  // Perimeter arc for clean UVs.
  let perimeter = 0;
  const dists = [0];
  for (let i = 0; i < points2D.length; i++) {
    const a = points2D[i];
    const b = points2D[(i + 1) % points2D.length];
    perimeter += Math.hypot(b[0] - a[0], b[1] - a[1]);
    dists.push(perimeter);
  }
  const invPerim = 1 / (perimeter || 1);

  for (let i = 0; i < points2D.length; i++) {
    const a = points2D[i];
    const b = points2D[(i + 1) % points2D.length];
    const u0 = dists[i] * invPerim;
    const u1 = dists[i + 1] * invPerim;
    acc.addQuad(
      [a[0], a[1], -hz],
      [b[0], b[1], -hz],
      [b[0], b[1], hz],
      [a[0], a[1], hz],
      [u0, 0],
      [u1, 0],
      [u1, 1],
      [u0, 1],
    );
  }

  // Compute centroid for fan triangulation (works for star-shaped profiles like I/H/C/L/rectangles).
  let cx = 0,
    cy = 0;
  for (const [x, y] of points2D) {
    cx += x;
    cy += y;
  }
  cx /= points2D.length;
  cy /= points2D.length;

  if (capEnd) {
    for (let i = 0; i < points2D.length; i++) {
      const a = points2D[i];
      const b = points2D[(i + 1) % points2D.length];
      acc.addTri(
        [cx, cy, hz],
        [a[0], a[1], hz],
        [b[0], b[1], hz],
        [0.5, 0.5], [a[0] + 0.5, a[1] + 0.5], [b[0] + 0.5, b[1] + 0.5],
        [0, 0, 1],
      );
    }
  }
  if (capStart) {
    for (let i = 0; i < points2D.length; i++) {
      const a = points2D[i];
      const b = points2D[(i + 1) % points2D.length];
      acc.addTri(
        [cx, cy, -hz],
        [b[0], b[1], -hz],
        [a[0], a[1], -hz],
        [0.5, 0.5], [b[0] + 0.5, b[1] + 0.5], [a[0] + 0.5, a[1] + 0.5],
        [0, 0, -1],
      );
    }
  }
  return acc;
}

export class GeometryBuilder {
  #spec;
  #ops = [];
  #merged = [];

  constructor(spec) {
    this.#spec = spec;
  }

  bevel(size) {
    if (!Number.isFinite(size) || size < 0) throw RangeError('Expected non-negative bevel size');
    this.#ops.push({ op: 'bevel', size });
    return this;
  }

  corrugate(options = {}) {
    this.#ops.push({
      op: 'corrugate',
      spacing: options.spacing ?? 0.24,
      depth: options.depth ?? 0.036,
      ridgeRatio: options.ridgeRatio ?? 0.36,
      slopeRatio: options.slopeRatio ?? 0.16,
      margin: options.margin ?? 0.06,
      bothSides: options.bothSides ?? true,
    });
    return this;
  }

  translate(x, y, z) {
    this.#ops.push({ op: 'translate', x, y, z });
    return this;
  }

  rotateX(radians) {
    this.#ops.push({ op: 'rotateX', radians });
    return this;
  }

  rotateY(radians) {
    this.#ops.push({ op: 'rotateY', radians });
    return this;
  }

  rotateZ(radians) {
    this.#ops.push({ op: 'rotateZ', radians });
    return this;
  }

  scale(x, y = x, z = x) {
    this.#ops.push({ op: 'scale', x, y, z });
    return this;
  }

  uvScale(u, v = u) {
    this.#ops.push({ op: 'uvScale', u, v });
    return this;
  }

  uvOffset(u, v) {
    this.#ops.push({ op: 'uvOffset', u, v });
    return this;
  }

  boxProjectUV(tileMeters = 1) {
    assertPositive(tileMeters, 'tileMeters');
    this.#ops.push({ op: 'boxProjectUV', tileMeters });
    return this;
  }

  merge(other) {
    if (other instanceof GeometryBuilder || other?.isBufferGeometry) {
      this.#merged.push(other);
      return this;
    }
    throw TypeError('Expected a GeometryBuilder or BufferGeometry');
  }

  union(other) {
    this.#ops.push({ op: 'csg', kind: 'union', other });
    return this;
  }

  subtract(other) {
    this.#ops.push({ op: 'csg', kind: 'subtract', other });
    return this;
  }

  intersect(other) {
    this.#ops.push({ op: 'csg', kind: 'intersect', other });
    return this;
  }

  simplify({ ratio, targetTriangles } = {}) {
    this.#ops.push({ op: 'simplify', ratio, targetTriangles });
    return this;
  }

  recipe() {
    return {
      spec: this.#spec,
      ops: this.#ops.map((o) =>
        o.op === 'csg'
          ? { op: 'csg', kind: o.kind, other: o.other instanceof GeometryBuilder ? o.other.recipe() : 'external-geometry' }
          : o,
      ),
      merged: this.#merged.map((m) => (m instanceof GeometryBuilder ? m.recipe() : 'external-geometry')),
    };
  }

  #buildRaw() {
    // Detect structural shape ops (bevel/corrugate) applied to box/panel primitives.
    let bevelSize = 0;
    let corrugateOpts = null;
    const transforms = [];
    for (const op of this.#ops) {
      if (op.op === 'bevel') bevelSize = op.size;
      else if (op.op === 'corrugate') corrugateOpts = op;
      else transforms.push(op);
    }

    let geo;
    const s = this.#spec;
    if (s.kind === 'box') {
      if (corrugateOpts) {
        geo = buildCorrugatedPanel(s.w, s.h, s.d, corrugateOpts).toBufferGeometry();
      } else {
        geo = buildBeveledBox(s.w, s.h, s.d, bevelSize).toBufferGeometry();
      }
    } else if (s.kind === 'cylinder') {
      geo = new CylinderGeometry(s.rTop, s.rBottom, s.h, s.radialSegments, 1, s.openEnded);
      if (!geo.index) {
        const idx = [];
        for (let i = 0; i < geo.attributes.position.count; i++) idx.push(i);
        geo.setIndex(idx);
      }
    } else if (s.kind === 'extrude') {
      geo = buildExtrudedProfile(s.points, s.length, s).toBufferGeometry();
    } else if (s.kind === 'empty') {
      geo = new MeshAccumulator().toBufferGeometry();
    } else {
      throw Error('Unknown geometry spec: ' + s.kind);
    }

    // Apply geometric transforms and UV ops in order.
    for (const t of transforms) {
      if (t.op === 'translate') {
        geo.translate(t.x, t.y, t.z);
      } else if (t.op === 'rotateX') {
        geo.rotateX(t.radians);
      } else if (t.op === 'rotateY') {
        geo.rotateY(t.radians);
      } else if (t.op === 'rotateZ') {
        geo.rotateZ(t.radians);
      } else if (t.op === 'scale') {
        const mat = new Matrix4().makeScale(t.x, t.y, t.z);
        applyMatrixWithNormals(geo, mat);
      } else if (t.op === 'uvScale') {
        const uv = geo.attributes.uv;
        for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * t.u, uv.getY(i) * t.v);
        uv.needsUpdate = true;
      } else if (t.op === 'uvOffset') {
        const uv = geo.attributes.uv;
        for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) + t.u, uv.getY(i) + t.v);
        uv.needsUpdate = true;
      } else if (t.op === 'boxProjectUV') {
        boxProjectGeometryUV(geo, t.tileMeters);
      } else if (t.op === 'csg') {
        const otherGeo = t.other instanceof GeometryBuilder ? t.other.#buildRaw() : t.other;
        const nextGeo = runRustCsg(t.kind, geo, otherGeo);
        geo.dispose();
        if (t.other instanceof GeometryBuilder) otherGeo.dispose();
        geo = nextGeo;
      } else if (t.op === 'simplify') {
        const nextGeo = runRustSimplify(geo, t);
        geo.dispose();
        geo = nextGeo;
      }
    }

    if (this.#merged.length) {
      const acc = new MeshAccumulator();
      if (geo.attributes.position.count > 0) acc.appendGeometry(geo);
      geo.dispose();
      for (const item of this.#merged) {
        const child = item instanceof GeometryBuilder ? item.#buildRaw() : item;
        if (child.attributes.position.count > 0) acc.appendGeometry(child);
        if (item instanceof GeometryBuilder) child.dispose();
      }
      geo = acc.toBufferGeometry();
    } else {
      geo.computeBoundingBox();
      geo.computeBoundingSphere();
    }

    geo.userData.forgeRecipe = this.recipe();
    return geo;
  }

  build({ cache = null, key = null } = {}) {
    if (!cache) return this.#buildRaw();
    const rec = this.recipe();
    const lease = cache.acquire('geometry', key ?? rec, () => this.#buildRaw(), { recipe: rec });
    const geo = lease.value;
    if (!geo.userData.forgeLeases) geo.userData.forgeLeases = [];
    geo.userData.forgeLeases.push(lease);
    return geo;
  }
}

function applyMatrixWithNormals(geo, matrix) {
  const pos = geo.attributes.position;
  const norm = geo.attributes.normal;
  const normalMat = new Matrix3().getNormalMatrix(matrix);
  const v = new Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i).applyMatrix4(matrix);
    pos.setXYZ(i, v.x, v.y, v.z);
    if (norm) {
      v.fromBufferAttribute(norm, i).applyMatrix3(normalMat).normalize();
      norm.setXYZ(i, v.x, v.y, v.z);
    }
  }
  pos.needsUpdate = true;
  if (norm) norm.needsUpdate = true;
}

function boxProjectGeometryUV(geo, tileMeters) {
  const pos = geo.attributes.position;
  const norm = geo.attributes.normal;
  const uv = geo.attributes.uv;
  const inv = 1 / tileMeters;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i),
      y = pos.getY(i),
      z = pos.getZ(i);
    const nx = Math.abs(norm.getX(i));
    const ny = Math.abs(norm.getY(i));
    const nz = Math.abs(norm.getZ(i));
    if (nx >= ny && nx >= nz) uv.setXY(i, z * inv, y * inv);
    else if (ny >= nx && ny >= nz) uv.setXY(i, x * inv, z * inv);
    else uv.setXY(i, x * inv, y * inv);
  }
  uv.needsUpdate = true;
}

function extractIndexedData(geo) {
  const posAttr = geo.attributes.position;
  if (!posAttr) throw TypeError('Expected geometry with position attribute');
  const positions =
    posAttr.array instanceof Float32Array ? posAttr.array : Float32Array.from(posAttr.array);
  const uvAttr = geo.attributes.uv;
  const uvs = uvAttr
    ? uvAttr.array instanceof Float32Array
      ? uvAttr.array
      : Float32Array.from(uvAttr.array)
    : new Float32Array((positions.length / 3) * 2);
  let indices;
  if (geo.index) {
    indices =
      geo.index.array instanceof Uint32Array ? geo.index.array : Uint32Array.from(geo.index.array);
  } else {
    const n = posAttr.count;
    indices = new Uint32Array(n);
    for (let i = 0; i < n; i++) indices[i] = i;
  }
  return { positions, uvs, indices };
}

function unpackForgeMeshPacket(packet) {
  if (!packet || packet.length < 2) throw Error('Invalid Forge mesh packet');
  const vCount = Math.round(packet[0]);
  const iCount = Math.round(packet[1]);
  const pStart = 2;
  const nStart = pStart + vCount * 3;
  const uStart = nStart + vCount * 3;
  const iStart = uStart + vCount * 2;
  const pos = packet.slice(pStart, nStart);
  const norm = packet.slice(nStart, uStart);
  const uv = packet.slice(uStart, iStart);
  const idx = new Uint32Array(iCount);
  for (let i = 0; i < iCount; i++) idx[i] = Math.round(packet[iStart + i]);
  const geo = new BufferGeometry();
  geo.setAttribute('position', new Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new Float32BufferAttribute(norm, 3));
  geo.setAttribute('uv', new Float32BufferAttribute(uv, 2));
  geo.setIndex(Array.from(idx));
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

const CSG_OP_IDS = { union: 0, subtract: 1, intersect: 2 };

function runRustCsg(opName, geoA, geoB) {
  const op = CSG_OP_IDS[opName];
  if (op === undefined) throw RangeError('Expected CSG op union, subtract, or intersect');
  const host = globalThis.__tideHost?.createSimulation?.();
  if (!host?.forgeCsgBoolean)
    throw Error('TIDE_MISSING_FORGE_CSG: rebuild Tide3D Wasm/native host with forgeCsgBoolean');
  try {
    const a = extractIndexedData(geoA);
    const b = extractIndexedData(geoB);
    const packet = host.forgeCsgBoolean(op, a.positions, a.indices, b.positions, b.indices);
    return unpackForgeMeshPacket(packet);
  } finally {
    host.free?.();
  }
}

function runRustSimplify(geo, { ratio, targetTriangles } = {}) {
  const currentTris = Geometry.triangleCount(geo);
  let target = targetTriangles;
  if (target === undefined) {
    const r = ratio ?? 0.5;
    if (!Number.isFinite(r) || r <= 0 || r > 1) throw RangeError('Expected simplify ratio in (0, 1]');
    target = Math.max(4, Math.round(currentTris * r));
  }
  if (!Number.isFinite(target) || target < 1) throw RangeError('Expected positive targetTriangles');
  const host = globalThis.__tideHost?.createSimulation?.();
  if (!host?.forgeQemSimplify)
    throw Error('TIDE_MISSING_FORGE_QEM: rebuild Tide3D Wasm/native host with forgeQemSimplify');
  try {
    const data = extractIndexedData(geo);
    const packet = host.forgeQemSimplify(data.positions, data.uvs, data.indices, Math.round(target));
    return unpackForgeMeshPacket(packet);
  } finally {
    host.free?.();
  }
}

export const Geometry = Object.freeze({
  box(width, height, depth) {
    assertPositive(width, 'width');
    assertPositive(height, 'height');
    assertPositive(depth, 'depth');
    return new GeometryBuilder({ kind: 'box', w: width, h: height, d: depth });
  },

  panel(width, height, thickness = 0.04) {
    return Geometry.box(width, height, thickness);
  },

  cylinder(radiusTop, radiusBottom, height, radialSegments = 16, openEnded = false) {
    if (!Number.isFinite(radiusTop) || radiusTop < 0 || !Number.isFinite(radiusBottom) || radiusBottom < 0)
      throw RangeError('Expected non-negative cylinder radii');
    if (radiusTop === 0 && radiusBottom === 0) throw RangeError('Cylinder radii cannot both be zero');
    assertPositive(height, 'height');
    return new GeometryBuilder({
      kind: 'cylinder',
      rTop: radiusTop,
      rBottom: radiusBottom,
      h: height,
      radialSegments: Math.max(3, Math.round(radialSegments)),
      openEnded: Boolean(openEnded),
    });
  },

  extrudeProfile(points2D, length, { capStart = true, capEnd = true } = {}) {
    return new GeometryBuilder({ kind: 'extrude', points: points2D, length, capStart, capEnd });
  },

  empty() {
    return new GeometryBuilder({ kind: 'empty' });
  },

  merge(geometries) {
    const acc = new MeshAccumulator();
    for (const item of geometries) {
      if (!item) continue;
      if (item instanceof GeometryBuilder) {
        const built = item.build();
        if (built.attributes.position.count > 0) acc.appendGeometry(built);
        built.dispose();
      } else if (item.isBufferGeometry) {
        if (item.attributes.position?.count > 0) acc.appendGeometry(item);
      } else {
        throw TypeError('Expected BufferGeometry or GeometryBuilder in Geometry.merge');
      }
    }
    return acc.toBufferGeometry();
  },

  boundingSize(geometry) {
    if (!geometry?.isBufferGeometry) throw TypeError('Expected BufferGeometry');
    if (!geometry.boundingBox) geometry.computeBoundingBox();
    const box = geometry.boundingBox ?? new Box3();
    const size = new Vector3();
    box.getSize(size);
    return [size.x, size.y, size.z];
  },

  triangleCount(geometry) {
    if (!geometry?.isBufferGeometry) return 0;
    return (geometry.index ? geometry.index.count : geometry.attributes.position?.count ?? 0) / 3;
  },

  csg(op, a, b) {
    const ga = a instanceof GeometryBuilder ? a.build() : a;
    const gb = b instanceof GeometryBuilder ? b.build() : b;
    try {
      return runRustCsg(op, ga, gb);
    } finally {
      if (a instanceof GeometryBuilder) ga.dispose();
      if (b instanceof GeometryBuilder) gb.dispose();
    }
  },

  simplify(geometry, options = {}) {
    const src = geometry instanceof GeometryBuilder ? geometry.build() : geometry;
    try {
      return runRustSimplify(src, options);
    } finally {
      if (geometry instanceof GeometryBuilder) src.dispose();
    }
  },

  release(geometry) {
    const leases = geometry?.userData?.forgeLeases;
    if (leases?.length) {
      leases.pop().release();
    } else if (geometry?.isBufferGeometry && !leases) {
      geometry.dispose();
    }
  },
});
