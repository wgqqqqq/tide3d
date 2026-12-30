// Convert points and lines without changing the application's geometry.
// Thin solid lines use the GPU rasterizer. Points and wide lines use quads.
import {
  BufferAttribute,
  BufferGeometry,
  Float32BufferAttribute,
  Matrix4,
  Vector3,
} from './three.core.js';

const cache = new WeakMap();
const wireframes = new WeakMap();

// WebGLRenderer emits three independent edges for every triangle, retaining
// shared edges and multiplying the triangle draw range by two. Keep the
// original attributes alive for indexed updates and material/pose sharing.
export function wireframeGeometry(source) {
  const { index, attributes, drawRange } = source;
  const count = index?.count ?? attributes.position.count;
  let wire = wireframes.get(source);
  if (!wire) {
    wire = { geometry: new BufferGeometry() };
    wireframes.set(source, wire);
  }
  const geometry = wire.geometry;
  geometry.attributes = attributes;
  if (wire.index !== index || wire.version !== index?.version || wire.count !== count) {
    const edges = new Uint32Array(6 * Math.floor(count / 3));
    for (let i = 0, j = 0; i + 2 < count; i += 3) {
      const a = index ? index.getX(i) : i;
      const b = index ? index.getX(i + 1) : i + 1;
      const c = index ? index.getX(i + 2) : i + 2;
      edges[j++] = a;
      edges[j++] = b;
      edges[j++] = b;
      edges[j++] = c;
      edges[j++] = c;
      edges[j++] = a;
    }
    geometry.setIndex(new BufferAttribute(edges, 1));
    wire.index = index;
    wire.version = index?.version;
    wire.count = count;
  }
  geometry.setDrawRange(drawRange.start * 2, drawRange.count * 2);
  return geometry;
}
const unlit = new WeakMap();

// Keep a live view of the application's material. Tints, alpha and maps
// can all change without incrementing Material.version.
function basic(material) {
  let proxy = unlit.get(material);
  if (!proxy) {
    proxy = Object.assign(Object.create(material), { isMeshBasicMaterial: true });
    unlit.set(material, proxy);
  }
  return proxy;
}

// The shared Sprite geometry already contains a centered quad and UVs.
// As in r188's sprite vertex shader, the world columns give the size,
// while only the camera and material.rotation determine the facing.
export function spriteMesh(source, camera) {
  const { material, center } = source;
  if (!material?.isSpriteMaterial || material.isNodeMaterial || source.count !== 1)
    throw new Error('Tide3D: expected one Sprite with SpriteMaterial');
  if (!material.visible) return null;
  let mesh = cache.get(source);
  if (!mesh) {
    mesh = { isMesh: true, id: source.id, matrixWorld: new Matrix4() };
    cache.set(source, mesh);
  }
  mesh.geometry = source.geometry;
  mesh.material = basic(material);
  mesh.frustumCulled = source.frustumCulled;
  const world = source.matrixWorld.__tideMatrixStorage ?? source.matrixWorld.elements;
  const v = camera.matrixWorldInverse.elements;
  const x = world[12],
    y = world[13],
    z = world[14];
  const factor =
    !material.sizeAttenuation && camera.isPerspectiveCamera
      ? -(v[2] * x + v[6] * y + v[10] * z + v[14])
      : 1;
  const sx = factor * Math.hypot(world[0], world[1], world[2]);
  const sy = factor * Math.hypot(world[4], world[5], world[6]);
  const c = Math.cos(material.rotation),
    s = Math.sin(material.rotation);
  const dst = mesh.matrixWorld.elements;
  // The inverse camera's orthonormal rows are its world right/up axes.
  for (let i = 0; i < 3; ++i) {
    const k = i * 4;
    dst[i] = sx * (v[k] * c + v[k + 1] * s);
    dst[i + 4] = sy * (v[k + 1] * c - v[k] * s);
    dst[i + 8] = v[k + 2];
    dst[i + 12] = world[i + 12] + (0.5 - center.x) * dst[i] + (0.5 - center.y) * dst[i + 4];
  }
  return mesh;
}

export const quads = Symbol('native point quads');
export const lineList = Symbol('native line list');

function asMesh(source, camera, material) {
  let mesh = cache.get(source);
  if (!mesh) {
    mesh = { isMesh: true, frustumCulled: false, id: source.id, geometry: new BufferGeometry() };
    cache.set(source, mesh);
  }
  mesh.matrixWorld = camera.matrixWorld;
  mesh.material = basic(material);
  mesh[quads] = null;
  return mesh;
}

export function expandPrimitive(source, camera, width, height, counters, backend, pixelRatio = 1) {
  const { material, geometry } = source;
  const points = source.isPoints;
  if (!material.visible || !width || !height) return null;
  if (
    (points ? !material.isPointsMaterial : !material.isLineBasicMaterial) ||
    material.isLineDashedMaterial
  )
    throw new Error('Tide3D: expected PointsMaterial or LineBasicMaterial');
  const tint = material.vertexColors && geometry.attributes.color;
  if (tint && tint.itemSize !== 3) throw Error('Tide3D: expected RGB vertex colors');
  const p = geometry.attributes.position;
  if (!p) return null;
  const positions = [],
    colors = [],
    uvs = [],
    indices = [];
  const modelView = new Matrix4().multiplyMatrices(camera.matrixWorldInverse, source.matrixWorld);
  const a = new Vector3(),
    b = new Vector3();
  // A Line or Points object does not have Mesh.getVertexPosition. Blend
  // absolute or relative position morphs in local space before clipping.
  const influences = source.morphTargetInfluences;
  const morphs = geometry.morphAttributes.position;
  const morph = morphs && influences ? new Vector3() : null;
  let weight = 0;
  if (morph) {
    for (let j = 0; j < morphs.length; j++) {
      if (
        !Number.isFinite(influences[j]) ||
        morphs[j].itemSize !== 3 ||
        morphs[j].count !== p.count
      )
        throw Error('Tide3D: invalid position morph target');
      weight += influences[j];
    }
  }
  const read = (point, i) => {
    const vertex = geometry.index?.getX(i) ?? i;
    point.fromBufferAttribute(p, vertex);
    if (morph) {
      if (!geometry.morphTargetsRelative) point.multiplyScalar(1 - weight);
      for (let j = 0; j < morphs.length; j++)
        if (influences[j])
          point.addScaledVector(morph.fromBufferAttribute(morphs[j], vertex), influences[j]);
    }
    return point.applyMatrix4(modelView);
  };
  const ca = new Vector3(),
    cb = new Vector3();
  const readTint = (c, i) => c.fromBufferAttribute(tint, geometry.index?.getX(i) ?? i);
  const { start, count } = geometry.drawRange;
  if (
    !Number.isSafeInteger(start) ||
    start < 0 ||
    (count !== Infinity && (!Number.isSafeInteger(count) || count < 0))
  )
    throw Error('Tide3D: expected nonnegative primitive draw range');
  const end = Math.min(geometry.index?.count ?? p.count, start + count);
  const perspective = camera.isPerspectiveCamera;
  const fy = camera.projectionMatrix.elements[5];
  const map = material.map;
  // Independent line primitives preserve the backend's native sample mask
  // and depth interpolation, including where transparent segments overlap.
  const thin = !points && backend && material.linewidth === 1 && !map && !material.alphaMap;
  // WebGL scales point size by pixel ratio and uses the logical viewport
  // height for attenuation. The two factors cancel for attenuated points.
  const size = material.size * (perspective && material.sizeAttenuation ? 1 : pixelRatio);
  if (
    points &&
    !tint &&
    !morph &&
    !material.alphaMap &&
    backend?.preparePoints &&
    !geometry.index &&
    p.itemSize === 3 &&
    p.array instanceof Float32Array &&
    !p.normalized &&
    !p.isInterleavedBufferAttribute &&
    p.getX === BufferAttribute.prototype.getX &&
    p.getY === BufferAttribute.prototype.getY &&
    p.getZ === BufferAttribute.prototype.getZ &&
    !material.aoMap &&
    !material.isShaderMaterial &&
    Number.isSafeInteger(start) &&
    start >= 0 &&
    Number.isSafeInteger(end) &&
    fy &&
    end - start >= 16 &&
    end - start <= 1048576 &&
    end * 3 <= p.array.length
  ) {
    if (map?.matrixAutoUpdate) map.updateMatrix();
    const params = new Float64Array([
      ...modelView.elements,
      ...(map?.matrix.elements ?? [1, 0, 0, 0, 1, 0, 0, 0, 1]),
      camera.near,
      camera.far,
      fy,
      height,
      size,
      +!!perspective,
      +!!material.sizeAttenuation,
      +!!map?.flipY,
    ]);
    const input = p.array.subarray(3 * start, 3 * end);
    const packed = backend.preparePoints(input, params);
    counters.transferCalls++;
    counters.transferBytes += input.byteLength + params.byteLength;
    counters.nativePointBytes += input.byteLength + params.byteLength;
    if (!packed.count) return null;
    const mesh = asMesh(source, camera, material);
    mesh[quads] = packed;
    counters.nativePoints += packed.count;
    counters.expandedPoints += packed.count;
    return mesh;
  }
  const units = (v) => (perspective ? Math.max(camera.near, -v.z) : 1) / (height * fy);
  const corner = (v, x, y) => positions.push(v.x + x, v.y + y, v.z);
  const loop = source.isLineLoop && end > start + 1;
  for (let i = start; i < end; i += source.isLineSegments ? 2 : 1) {
    const k = positions.length / 3;
    read(a, i);
    if (points) {
      if (-a.z < camera.near || -a.z > camera.far) continue;
      // gl_PointSize is clamped after perspective attenuation. A distant
      // subpixel point must still cover one physical pixel at 1×.
      const pixel = units(a);
      const radius = Math.max(
        pixel,
        size * (perspective && material.sizeAttenuation ? 0.5 / fy : pixel),
      );
      corner(a, -radius, -radius);
      corner(a, radius, -radius);
      corner(a, radius, radius);
      corner(a, -radius, radius);
      if (tint) {
        readTint(ca, i);
        cb.copy(ca);
      }
      counters.expandedPoints++;
    } else {
      if (i + 1 >= end && !loop) break;
      const next = i + 1 < end ? i + 1 : start;
      read(b, next);
      if (a.equals(b) || (a.z > -camera.near && b.z > -camera.near)) continue;
      if (tint) {
        readTint(ca, i);
        readTint(cb, next);
      }
      if (a.z > -camera.near) {
        const f = (-camera.near - a.z) / (b.z - a.z);
        a.lerp(b, f);
        if (tint) ca.lerp(cb, f);
      }
      if (b.z > -camera.near) {
        const f = (-camera.near - b.z) / (a.z - b.z);
        b.lerp(a, f);
        if (tint) cb.lerp(ca, f);
      }
      if (thin) {
        positions.push(a.x, a.y, a.z, b.x, b.y, b.z);
        indices.push(k, k + 1);
        if (tint) colors.push(ca.x, ca.y, ca.z, cb.x, cb.y, cb.z);
        counters.expandedSegments++;
        continue;
      }
      const ua = units(a),
        ub = units(b);
      const dx = b.x / ub - a.x / ua,
        dy = b.y / ub - a.y / ua;
      const len = Math.hypot(dx, dy);
      if (!len) continue;
      const x = (-dy * material.linewidth) / len,
        y = (dx * material.linewidth) / len;
      corner(a, -x * ua, -y * ua);
      corner(b, -x * ub, -y * ub);
      corner(b, x * ub, y * ub);
      corner(a, x * ua, y * ua);
      counters.expandedSegments++;
    }
    // Carry both endpoint colors through the clipped camera-space quad.
    if (tint) {
      colors.push(ca.x, ca.y, ca.z, cb.x, cb.y, cb.z, cb.x, cb.y, cb.z, ca.x, ca.y, ca.z);
    }
    indices.push(k, k + 1, k + 2, k, k + 2, k + 3);
    uvs.push(0, 0, 1, 0, 1, 1, 0, 1);
  }
  if (!indices.length) return null;
  const mesh = asMesh(source, camera, material);
  mesh.geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
  mesh.material[lineList] = !!thin;
  if (thin) {
    // Shared indexed mesh storage accepts multiples of three. Pad just
    // the tail with zero-length segments, which produce no fragments.
    while (indices.length % 3) indices.push(0, 0);
    mesh.geometry.deleteAttribute('uv');
  } else mesh.geometry.setAttribute('uv', new Float32BufferAttribute(uvs, 2));
  if (tint) mesh.geometry.setAttribute('color', new Float32BufferAttribute(colors, 3));
  else mesh.geometry.deleteAttribute('color');
  mesh.geometry.setIndex(indices);
  return mesh;
}
