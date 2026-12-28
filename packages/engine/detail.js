// A policy for ordinary meshes. The level retains object identity, transforms,
// material and visibility. Both geometry variants are borrowed from the caller.
const managed = new WeakSet();

function triangles(geometry) {
  if (
    !geometry?.isBufferGeometry ||
    !geometry.attributes.position ||
    Object.keys(geometry.morphAttributes).length
  )
    throw TypeError('Expected static triangle geometry for both detail levels');
  const count = geometry.index?.count ?? geometry.attributes.position.count;
  const { start, count: limit } = geometry.drawRange;
  const n = Math.min(count - start, limit);
  if (!Number.isSafeInteger(n) || n < 3 || n % 3)
    throw RangeError('Expected a non-empty triangle draw range');
  return n / 3;
}

function setTier(entry, low) {
  for (const part of entry.parts) part.mesh.geometry = low ? part.low : part.high;
  entry.low = low;
}

export class DetailLevels {
  #entries = new Map();
  #switches = 0;
  #hysteresis;
  #disposed = false;

  constructor({ hysteresis = 0.08 } = {}) {
    if (!Number.isFinite(hysteresis) || hysteresis < 0 || hysteresis >= 1)
      throw RangeError('Expected detail hysteresis in [0, 1)');
    this.#hysteresis = hysteresis;
  }

  get size() {
    return this.#entries.size;
  }

  add(object, reduced, { size, below = 0.1 } = {}) {
    if (this.#disposed) throw Error('DetailLevels has been disposed');
    if (!object?.isObject3D || this.#entries.has(object))
      throw TypeError('Expected a unique detail object');
    if (!Number.isFinite(size) || size <= 0 || !Number.isFinite(below) || below <= 0)
      throw RangeError('Expected a positive local size and screen fraction');
    const single = reduced?.isBufferGeometry;
    if (single ? !object.isMesh : typeof reduced?.get !== 'function')
      throw TypeError('Pass a reduced geometry for one mesh, or a geometry map for a group');
    const parts = [];
    // Record once. Never traverse or clone an entire prefab during selection.
    object.traverse((mesh) => {
      if (!mesh.isMesh || (single && mesh !== object)) return;
      const high = mesh.geometry;
      const low = single ? reduced : reduced.get(high);
      if (low === undefined) return;
      if (managed.has(mesh)) throw Error('Mesh already managed by DetailLevels');
      if (mesh.isInstancedMesh || mesh.isSkinnedMesh || mesh.isBatchedMesh)
        throw TypeError('DetailLevels only supports ordinary static meshes');
      const full = triangles(high);
      const coarse = triangles(low);
      if (coarse >= full) throw RangeError('Reduced geometry must use fewer triangles');
      parts.push({ mesh, high, low, full, coarse });
    });
    if (!parts.length) throw Error('No matching geometry for this detail object');
    for (const part of parts) managed.add(part.mesh);
    this.#entries.set(object, { size, below, parts, low: false, initial: true });
    return this;
  }

  update(camera) {
    if (this.#disposed) throw Error('DetailLevels has been disposed');
    if (!camera?.isPerspectiveCamera && !camera?.isOrthographicCamera)
      throw TypeError('Expected a perspective or orthographic camera');
    camera.updateWorldMatrix(true, false);
    // One local diameter projected about the root pivot into viewport-height
    // units. The projection includes zoom and view offsets on both hosts.
    const projection = Math.abs(camera.projectionMatrix.elements[5]) / 2;
    const view = camera.matrixWorldInverse.elements;
    for (const [object, entry] of this.#entries) {
      object.updateWorldMatrix(true, false);
      const world = object.matrixWorld;
      const m = world.elements;
      const size = entry.size * world.getMaxScaleOnAxis();
      let extent = size * projection;
      if (camera.isPerspectiveCamera) {
        const depth = -(view[2] * m[12] + view[6] * m[13] + view[10] * m[14] + view[14]);
        // Let the renderer cull objects behind the eye. Keep the full mesh
        // where the representative sphere cuts the near plane.
        if (depth + size / 2 <= 0) continue;
        extent = depth <= camera.near + size / 2 ? Infinity : extent / depth;
      }
      const band = entry.initial ? 0 : this.#hysteresis;
      const low = extent < entry.below * (entry.low ? 1 + band : 1 - band);
      entry.initial = false;
      if (low === entry.low) continue;
      // Explicit geometry replacement wins over a later automatic change.
      if (entry.parts.some((p) => p.mesh.geometry !== (entry.low ? p.low : p.high))) {
        this.remove(object);
        continue;
      }
      setTier(entry, low);
      this.#switches++;
    }
    return this;
  }

  snapshot() {
    let low = 0,
      fullTriangles = 0,
      selectedTriangles = 0;
    for (const entry of this.#entries.values()) {
      if (entry.low) low++;
      for (const p of entry.parts) {
        fullTriangles += p.full;
        selectedTriangles += entry.low ? p.coarse : p.full;
      }
    }
    const objects = this.#entries.size;
    return {
      objects,
      high: objects - low,
      low,
      switches: this.#switches,
      fullTriangles,
      selectedTriangles,
    };
  }

  remove(object) {
    const entry = this.#entries.get(object);
    if (!entry) return false;
    this.#entries.delete(object);
    for (const p of entry.parts) {
      managed.delete(p.mesh);
      if (entry.low && p.mesh.geometry === p.low) p.mesh.geometry = p.high;
    }
    return true;
  }

  dispose() {
    for (const object of this.#entries.keys()) this.remove(object);
    this.#disposed = true;
  }
}
