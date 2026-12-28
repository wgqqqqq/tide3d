// Keep the same BufferGeometry class for loaders, helpers and application code.
// A native host can borrow dense typed arrays for a complete operation. Other
// layouts retain three.core's accessor, morph-target and diagnostic behavior.
import {
  Box3,
  BufferAttribute,
  BufferGeometry,
  Sphere,
  Float32BufferAttribute,
  Uint16BufferAttribute,
  Uint32BufferAttribute,
} from './three.core.js';

const stats = {
  normals: 0,
  boxes: 0,
  spheres: 0,
  vertices: 0,
  milliseconds: 0,
  generated: 0,
  generatedVertices: 0,
  generationMilliseconds: 0,
  transforms: 0,
  transformedVertices: 0,
  transformMilliseconds: 0,
  roadSegments: 0,
  roadVertices: 0,
  heightfields: 0,
  heightfieldVertices: 0,
  heightfieldMilliseconds: 0,
};
let installed = false;

export function geometryStats() {
  return { ...stats };
}

function packed(a, size) {
  const base = BufferAttribute.prototype;
  return (
    a instanceof BufferAttribute &&
    !a.normalized &&
    a.itemSize === size &&
    a.count * size === a.array?.length &&
    a.getX === base.getX &&
    (size === 1 || (a.getY === base.getY && a.getZ === base.getZ))
  );
}

function positions(a) {
  return packed(a, 3) && a.count >= 128 && a.array instanceof Float32Array;
}

// The concrete three.js typed-attribute constructors copy typed arrays.
// Start empty and adopt the Rust allocation while preserving class identity.
function attribute(Type, array, size) {
  const out = new Type([], size);
  out.array = array;
  out.count = array.length / size;
  return out;
}

function populate(geometry, data) {
  const { groups, index, position, normal, uv } = data;
  for (let i = 0; i < (groups?.length ?? 0); i += 3)
    geometry.addGroup(groups[i], groups[i + 1], groups[i + 2]);
  geometry.setIndex(
    attribute(
      index instanceof Uint16Array ? Uint16BufferAttribute : Uint32BufferAttribute,
      index,
      1,
    ),
  );
  geometry.setAttribute('position', attribute(Float32BufferAttribute, position, 3));
  geometry.setAttribute('normal', attribute(Float32BufferAttribute, normal, 3));
  geometry.setAttribute('uv', attribute(Float32BufferAttribute, uv, 2));
  return geometry;
}

function installConstructors(host, now) {
  Object.defineProperty(BufferGeometry.prototype, Symbol.for('tide3d.generateGeometry'), {
    configurable: true,
    value() {
      const p = this.parameters;
      for (const k of Object.keys(p)) {
        if (k === 'openEnded' ? typeof p[k] !== 'boolean' : !Number.isFinite(p[k])) return false;
      }
      const start = now();
      const data = host.generateGeometry(this.type, p);
      if (!data) return false;
      populate(this, data);
      stats.generated++;
      stats.generatedVertices += data.position.length / 3;
      stats.generationMilliseconds += now() - start;
      return true;
    },
  });
}

export function installNativeGeometry() {
  const host = globalThis.__native;
  if (installed || !host?.geometryNormals || !host.geometryBounds) return;
  installed = true;
  const proto = BufferGeometry.prototype;
  const { computeVertexNormals, normalizeNormals } = proto;
  const now = host.clock || Date.now;
  if (host.generateGeometry) installConstructors(host, now);
  if (host.geometryTransform) installTransforms(host, now);

  function record(name, count, start) {
    stats[name]++;
    stats.vertices += count;
    stats.milliseconds += now() - start;
  }

  proto.computeVertexNormals = function () {
    const p = this.getAttribute('position');
    const n = this.getAttribute('normal');
    const i = this.index;
    if (
      !positions(p) ||
      this.normalizeNormals !== normalizeNormals ||
      (i &&
        !(packed(i, 1) && (i.array instanceof Uint16Array || i.array instanceof Uint32Array))) ||
      (n &&
        n.count === p.count &&
        (!positions(n) ||
          n.setXYZ !== BufferAttribute.prototype.setXYZ ||
          n.array.buffer === p.array.buffer ||
          n.array.buffer === i?.array.buffer))
    ) {
      return computeVertexNormals.call(this);
    }
    const start = now();
    const data = host.geometryNormals(p.array, i?.array ?? null);
    if (!data) return computeVertexNormals.call(this);
    let out = n;
    if (!out || out.count !== p.count) {
      out = new BufferAttribute(data, 3);
      this.setAttribute('normal', out);
    } else {
      out.array.set(data);
    }
    out.needsUpdate = true;
    record('normals', p.count, start);
  };

  for (const sphere of [false, true]) {
    const key = sphere ? 'computeBoundingSphere' : 'computeBoundingBox';
    const original = proto[key];
    proto[key] = function () {
      const p = this.getAttribute('position');
      if (!positions(p) || this.morphAttributes.position?.length) return original.call(this);
      const start = now();
      const data = host.geometryBounds(p.array, sphere);
      if (!data) return original.call(this);
      const [x, y, z, u, v, w, radius] = data;
      if (sphere) {
        const out = (this.boundingSphere ??= new Sphere());
        out.center.set((x + u) * 0.5, (y + v) * 0.5, (z + w) * 0.5);
        out.radius = radius;
      } else {
        const out = (this.boundingBox ??= new Box3());
        out.min.set(x, y, z);
        out.max.set(u, v, w);
      }
      record(sphere ? 'spheres' : 'boxes', p.count, start);
    };
  }
}

// Let BufferGeometry keep its original ordering, normal-matrix computation,
// bounds refresh and version increments. Accelerate only the dense inner loop.
function installTransforms(host, now) {
  const base = BufferAttribute.prototype;
  const { getX, getY, getZ, setXYZ } = base;
  for (const [key, size] of [
    ['applyMatrix4', 16],
    ['applyNormalMatrix', 9],
  ]) {
    const original = base[key];
    base[key] = function (matrix) {
      if (
        this.count < 16 ||
        !packed(this, 3) ||
        !(this.array instanceof Float32Array) ||
        this.getX !== getX ||
        this.getY !== getY ||
        this.getZ !== getZ ||
        this.setXYZ !== setXYZ
      )
        return original.call(this, matrix);
      const elements = matrix.elements;
      if (!Array.isArray(elements) || elements.length !== size) return original.call(this, matrix);
      for (let i = 0; i < size; i++)
        if (!Number.isFinite(elements[i])) return original.call(this, matrix);
      const start = now();
      const values = host.geometryTransform(this.array, elements);
      if (!values) return original.call(this, matrix);
      this.array.set(values);
      stats.transforms++;
      stats.transformedVertices += this.count;
      stats.transformMilliseconds += now() - start;
      return this;
    };
  }
}

// Hosts without the native binding, including the browser, use the same
// lattice hash, interpolation order and Float32 elevation boundary.
function noise(x, z, seed) {
  const ix = Math.floor(x),
    iz = Math.floor(z);
  function hash(i, j) {
    let h = Math.imul(i, 0x8da6b343) ^ Math.imul(j, 0xd8163841) ^ seed;
    h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
    h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
    return ((h ^ (h >>> 16)) >>> 0) / 2147483648 - 1;
  }
  function smooth(t) {
    return t * t * (3 - 2 * t);
  }
  function mix(a, b, t) {
    return a + (b - a) * t;
  }
  const tx = smooth(x - ix),
    tz = smooth(z - iz);
  return mix(
    mix(hash(ix, iz), hash(ix + 1, iz), tx),
    mix(hash(ix, iz + 1), hash(ix + 1, iz + 1), tx),
    tz,
  );
}

// Bound work to each segment's expanded rectangle. At crossings use the
// earliest nearest segment, matching Rust regardless of tree node order.
function gradeRoad(
  { width, depth, x, z, segments: n, roadWidth, shoulder },
  points,
  heights,
  stride,
  halo,
) {
  const half = roadWidth * 0.5,
    reach = half + shoulder;
  const best = new Float64Array(heights.length).fill(Infinity);
  const result = heights.slice();
  let active = false;
  for (let i = 3; i < points.length; i += 3) {
    const ax = points[i - 3],
      ay = points[i - 2],
      az = points[i - 1];
    const dx = points[i] - ax,
      dy = points[i + 1] - ay,
      dz = points[i + 2] - az;
    const d2 = dx * dx + dz * dz;
    if (d2 === 0) continue;
    active = true;
    const loX = Math.max(-halo, Math.floor(((Math.min(ax, points[i]) - reach - x) / width) * n));
    const hiX = Math.min(n + halo, Math.ceil(((Math.max(ax, points[i]) + reach - x) / width) * n));
    const loZ = Math.max(
      -halo,
      Math.floor(((Math.min(az, points[i + 2]) - reach - z) / depth) * n),
    );
    const hiZ = Math.min(
      n + halo,
      Math.ceil(((Math.max(az, points[i + 2]) + reach - z) / depth) * n),
    );
    for (let row = loZ; row <= hiZ; row++) {
      const v = z + (row / n) * depth - az;
      for (let col = loX; col <= hiX; col++) {
        const k = (row + halo) * stride + col + halo,
          u = x + (col / n) * width - ax;
        const t = Math.min(1, Math.max(0, (u * dx + v * dz) / d2));
        const rx = u - dx * t,
          rz = v - dz * t,
          d = rx * rx + rz * rz;
        if (d > reach * reach || d >= best[k]) continue;
        best[k] = d;
        const y = ay + dy * t;
        const blend = d <= half * half ? 0 : Math.min(1, (Math.sqrt(d) - half) / shoulder);
        result[k] = y + (heights[k] - y) * blend * blend * (3 - 2 * blend);
      }
    }
  }
  if (!active) throw new RangeError('Invalid road profile');
  return result;
}

function buildHeightfield(params, heights, points) {
  const { width, depth, x, z, seed, amplitude, frequency, octaves, segments: n } = params;
  const side = n + 1,
    count = side * side;
  const halo = heights ? 0 : 1;
  const stride = side + 2 * halo;
  const dx = width / n,
    dz = depth / n;
  if (!heights) {
    heights = new Float32Array(stride * stride);
    for (let k = 0; k < heights.length; k++) {
      const px = x + (((k % stride) - 1) / n) * width;
      const pz = z + ((Math.floor(k / stride) - 1) / n) * depth;
      let sum = 0,
        total = 0,
        weight = 1,
        scale = frequency;
      for (let i = 0; i < octaves; i++) {
        sum += weight * noise(px * scale, pz * scale, seed + i);
        total += weight;
        weight *= 0.5;
        scale *= 2;
      }
      heights[k] = (amplitude * sum) / total;
    }
  } else if (!heights.every(Number.isFinite)) throw new RangeError('Invalid heightfield');
  if (points) heights = gradeRoad(params, points, heights, stride, halo);
  const position = new Float32Array(count * 3),
    normal = new Float32Array(count * 3);
  const uv = new Float32Array(count * 2);
  const index = count > 65535 ? new Uint32Array(6 * n * n) : new Uint16Array(6 * n * n);
  let cursor = 0;
  for (let j = 0; j <= n; j++)
    for (let i = 0; i <= n; i++) {
      const k = (j + halo) * stride + i + halo,
        a = j * side + i,
        b = a + side;
      const l = +(i + halo > 0),
        r = +(i < n + halo),
        back = +(j + halo > 0),
        front = +(j < n + halo);
      const nx = (heights[k - l] - heights[k + r]) / ((l + r) * dx);
      const nz = (heights[k - back * stride] - heights[k + front * stride]) / ((back + front) * dz);
      const inv = 1 / Math.sqrt(nx * nx + 1 + nz * nz);
      position[3 * a] = x + (i / n) * width;
      position[3 * a + 1] = heights[k];
      position[3 * a + 2] = z + (j / n) * depth;
      normal[3 * a] = nx * inv;
      normal[3 * a + 1] = inv;
      normal[3 * a + 2] = nz * inv;
      uv[2 * a] = i / n;
      uv[2 * a + 1] = 1 - j / n;
      if (i < n && j < n) {
        index[cursor++] = a;
        index[cursor++] = b;
        index[cursor++] = a + 1;
        index[cursor++] = b;
        index[cursor++] = b + 1;
        index[cursor++] = a + 1;
      }
    }
  return { position, normal, uv, index };
}

export function heightfieldGeometry(
  width,
  depth,
  {
    segments = 64,
    origin = [0, 0],
    heights,
    road,
    seed = 0,
    amplitude = 8,
    frequency = 0.03,
    octaves = 4,
  } = {},
) {
  const [x, z] = origin;
  if (
    ![width, depth, x, z, seed, amplitude, frequency].every(Number.isFinite) ||
    !Number.isInteger(segments) ||
    segments < 1 ||
    segments > 1023 ||
    !Number.isInteger(octaves) ||
    octaves < 1 ||
    octaves > 12 ||
    !Number.isInteger(seed) ||
    seed < 0 ||
    seed > 0xffffffff ||
    width < 1e-6 ||
    width > 1e9 ||
    depth < 1e-6 ||
    depth > 1e9 ||
    Math.abs(x) > 1e9 ||
    Math.abs(z) > 1e9 ||
    amplitude < 0 ||
    amplitude > 1e9 ||
    frequency < 0 ||
    frequency > 1024 ||
    (heights !== undefined &&
      (!(heights instanceof Float32Array) || heights.length !== (segments + 1) ** 2))
  )
    throw new RangeError('Invalid heightfield');
  const p = { width, depth, x, z, seed, amplitude, frequency, octaves, segments };
  const host = globalThis.__native;
  let points;
  if (road !== undefined) {
    const { width: roadWidth, shoulder = 0 } = road;
    points = road.points;
    if (
      !(points instanceof Float32Array) ||
      points.length < 6 ||
      points.length > 3 * 65537 ||
      points.length % 3 ||
      !Number.isFinite(roadWidth) ||
      roadWidth < 1e-6 ||
      roadWidth > 1e9 ||
      !Number.isFinite(shoulder) ||
      shoulder < 0 ||
      shoulder > 1e9
    )
      throw new RangeError('Invalid road profile');
    p.roadWidth = roadWidth;
    p.shoulder = shoulder;
  }
  if (!installed || !(points ? host?.geometryRoad : host?.geometryHeightfield)) {
    if (points && !points.every((v) => Math.abs(v) <= 1e9))
      throw new RangeError('Invalid road profile');
    return populate(new BufferGeometry(), buildHeightfield(p, heights, points));
  }
  const now = host.clock || Date.now;
  const start = now();
  const data = points
    ? host.geometryRoad(p, heights ?? null, points)
    : host.geometryHeightfield(p, heights ?? null);
  const result = populate(new BufferGeometry(), data);
  if (points) {
    stats.roadSegments += points.length / 3 - 1;
    stats.roadVertices += result.attributes.position.count;
  }
  stats.heightfields++;
  stats.heightfieldVertices += result.attributes.position.count;
  stats.heightfieldMilliseconds += now() - start;
  return result;
}

// Static samples in any 2D plane. Keep input order for ties and radius
// candidates so a caller can safely index its own metadata and reduce in order.
function pointPairs(values, allowEmpty) {
  if (
    !(values instanceof Float64Array) ||
    (!allowEmpty && !values.length) ||
    values.length % 2 ||
    values.length > 2 ** 21
  )
    throw new RangeError('Expected up to 1,048,576 packed Float64 coordinate pairs');
}
function checkPoint(x, y) {
  if (!Number.isFinite(x) || Math.abs(x) > 1e9 || !Number.isFinite(y) || Math.abs(y) > 1e9)
    throw new RangeError('Expected finite coordinates within ±1e9');
}

export class PointIndex2D {
  #native;
  #points;

  constructor(points) {
    pointPairs(points, false);
    for (let i = 0; i < points.length; i += 2) checkPoint(points[i], points[i + 1]);
    this.#native = globalThis.__native?.geometryPointIndex?.(points);
    if (!this.#native) this.#points = new Float64Array(points);
  }

  get isNative() {
    return !!this.#native;
  }

  nearest(x, y) {
    checkPoint(x, y);
    if (this.#native) return this.#native.nearest(x, y);
    const points = this.#points;
    let best = Infinity;
    let id = 0;
    for (let i = 0; i < points.length; i += 2) {
      const dx = points[i] - x;
      const dy = points[i + 1] - y;
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d < best) {
        best = d;
        id = i / 2;
      }
    }
    return id;
  }

  nearestBatch(xy) {
    pointPairs(xy, true);
    if (this.#native) {
      const ids = this.#native.nearestBatch(xy);
      if (!ids) throw new RangeError('Invalid point coordinates');
      return ids;
    }
    const ids = new Uint32Array(xy.length / 2);
    for (let i = 0; i < ids.length; i++) ids[i] = this.nearest(xy[2 * i], xy[2 * i + 1]);
    return ids;
  }

  within(x, y, radius) {
    checkPoint(x, y);
    if (!Number.isFinite(radius) || radius < 0) throw new RangeError('Invalid search radius');
    if (this.#native) return this.#native.within(x, y, radius);
    const points = this.#points;
    const ids = [];
    for (let i = 0; i < points.length; i += 2) {
      const dx = points[i] - x;
      const dy = points[i + 1] - y;
      if (Math.sqrt(dx * dx + dy * dy) <= radius) ids.push(i / 2);
    }
    return new Uint32Array(ids);
  }
}
