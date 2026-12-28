// Convert a simple point cloud or independent line segments to camera-facing
// quads. Keep ownership of source geometry and material with the application.
import {
  BufferAttribute,
  BufferGeometry,
  Float32BufferAttribute,
  Matrix4,
  Vector3,
} from './three.core.js';

const cache = new WeakMap();

export const quads = Symbol('native point quads');

function asMesh(source, camera, material) {
  let mesh = cache.get(source);
  if (!mesh) {
    mesh = { isMesh: true, frustumCulled: false, id: source.id, geometry: new BufferGeometry() };
    cache.set(source, mesh);
  }
  mesh.matrixWorld = camera.matrixWorld;
  mesh.material = Object.assign(Object.create(material), { isMeshBasicMaterial: true });
  mesh[quads] = null;
  return mesh;
}

export function expandPrimitive(source, camera, width, height, counters, backend) {
  const { material, geometry } = source;
  const points = source.isPoints;
  if (!material.visible || !width || !height) return null;
  if (
    (points ? !material.isPointsMaterial : !material.isLineBasicMaterial) ||
    material.isLineDashedMaterial ||
    material.vertexColors
  )
    throw new Error('Tide3D: expected uniform PointsMaterial or LineBasicMaterial');
  const p = geometry.attributes.position;
  if (!p) return null;
  const positions = [],
    uvs = [],
    indices = [];
  const modelView = new Matrix4().multiplyMatrices(camera.matrixWorldInverse, source.matrixWorld);
  const a = new Vector3(),
    b = new Vector3();
  const read = (point, i) =>
    point.fromBufferAttribute(p, geometry.index?.getX(i) ?? i).applyMatrix4(modelView);
  const { start, count } = geometry.drawRange;
  const end = Math.min(geometry.index?.count ?? p.count, start + count);
  const perspective = camera.isPerspectiveCamera;
  const fy = camera.projectionMatrix.elements[5];
  const map = material.map;
  if (
    points &&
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
      material.size,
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
  for (let i = start; i < end; i += points ? 1 : 2) {
    const k = positions.length / 3;
    read(a, i);
    if (points) {
      if (-a.z < camera.near || -a.z > camera.far) continue;
      const radius =
        material.size * (perspective && material.sizeAttenuation ? 0.5 / fy : units(a));
      corner(a, -radius, -radius);
      corner(a, radius, -radius);
      corner(a, radius, radius);
      corner(a, -radius, radius);
      counters.expandedPoints++;
    } else {
      if (i + 1 >= end) break;
      read(b, i + 1);
      if (a.equals(b) || (a.z > -camera.near && b.z > -camera.near)) continue;
      if (a.z > -camera.near) a.lerp(b, (-camera.near - a.z) / (b.z - a.z));
      if (b.z > -camera.near) b.lerp(a, (-camera.near - b.z) / (a.z - b.z));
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
    indices.push(k, k + 1, k + 2, k, k + 2, k + 3);
    uvs.push(0, 0, 1, 0, 1, 1, 0, 1);
  }
  if (!indices.length) return null;
  const mesh = asMesh(source, camera, material);
  mesh.geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
  mesh.geometry.setAttribute('uv', new Float32BufferAttribute(uvs, 2));
  mesh.geometry.setIndex(indices);
  return mesh;
}
