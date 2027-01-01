import { Frustum, BufferGeometry } from './three.core.js';
import { instanceSource } from './instances.js';
import { hasPose } from './skin.js';

// Keep tiny scenes on the existing path. One native call tests ordinary mesh
// bounds against both camera and shadow planes. Keep a separate cache for each tree. Compare scalar values
// on every pass because users can mutate bounds in place.
const minCullBatch = 16;

// Unbound InstancedMesh (including StaticCluster HLOD proxies) opts into frustum
// culling once an explicit boundingSphere is assigned or computed. Leaving
// boundingSphere === null preserves compatibility for callers that mutate instance
// matrices without updating bounds and avoids side-effecting bounds during traversal.
export function canCullObject(o) {
  if (!o.frustumCulled) return false;
  if (!o.isInstancedMesh) return true;
  return !o[instanceSource] && o.boundingSphere != null && o.count > 0;
}

export function writePlanes(dst, at, frustum, compare = false) {
  let changed = !compare;
  const planes = frustum.planes;
  for (let i = 0; i < planes.length; ++i) {
    const { normal, constant } = planes[i];
    const { x, y, z } = normal;
    if (!changed && dst[at] === x && dst[at + 1] === y &&
        dst[at + 2] === z && dst[at + 3] === constant) {
      at += 4;
      continue;
    }
    changed = true;
    dst[at++] = x;
    dst[at++] = y;
    dst[at++] = z;
    dst[at++] = constant;
  }
  return changed;
}

export class Visibility {
  #lists = new WeakMap();
  #planes = new Float64Array(48);
  #records = new Float64Array(0);
  #indices = new Uint32Array(0);
  #result = new Uint8Array(0);

  test(backend, objects, camera, shadow, counters, tree, target = 0) {
    const retained = tree?.cull;
    if (
      (!retained && !backend.cullSpheres) ||
      objects.length < minCullBatch ||
      (shadow && shadow.intersectsObject !== Frustum.prototype.intersectsObject)
    )
      return null;

    if (this.#indices.length < objects.length)
      this.#indices = new Uint32Array(Math.max(objects.length, this.#indices.length * 2));
    const indices = this.#indices;
    let n = 0;
    for (let i = 0; i < objects.length; i++) {
      const o = objects[i];
      if (
        o.isMesh &&
        canCullObject(o) &&
        !o.isBatchedMesh &&
        !hasPose(o) &&
        o.geometry.attributes.position
      )
        indices[n++] = i;
    }
    if (n < minCullBatch) return null;

    // Old backends still accept full rows. A retained world needs only
    // [list index, object id, local sphere.xyzw, castsShadow] for edits.
    const stride = retained ? 7 : 21;
    if (this.#records.length < n * stride)
      this.#records = new Float64Array(Math.max(n * stride, this.#records.length * 2));
    // A colour pass and a normals prepass can show different subsets of
    // the same tree. Use four bounded slots, with a full delta on collision.
    const slot = target & 3;
    let list;
    if (retained) {
      let views = this.#lists.get(tree);
      if (!views) this.#lists.set(tree, (views = []));
      list = views[slot];
      if (!list || list.rows.length < n * 6) {
        const rows = new Float64Array(Math.max(n * 6, (list?.rows.length ?? 0) * 2));
        if (list?.target === target) rows.set(list.rows);
        views[slot] = list = { rows, count: list?.target === target ? list.count : 0, target };
      } else if (list.target !== target) {
        list.target = target;
        list.count = 0;
      }
    }
    let edits = 0;
    const records = this.#records;
    let count = 0;
    for (let i = 0; i < n; i++) {
      const index = indices[i];
      const o = objects[index];
      const owner = o.boundingSphere === undefined ? o.geometry : o;
      if (owner.boundingSphere === null) {
        // Custom bounds hooks can observe traversal order. Leave them to the
        // regular intersectsObject call at the object's original position.
        if (owner.computeBoundingSphere !== BufferGeometry.prototype.computeBoundingSphere)
          continue;
        owner.computeBoundingSphere();
      }
      const sphere = owner.boundingSphere;
      if (!sphere) continue;
      if (retained) {
        const id = o.id;
        if (id !== id >>> 0) continue;
        const { x, y, z } = sphere.center,
          r = sphere.radius,
          cast = o.castShadow ? 1 : 0;
        const a = list.rows,
          k = count * 6;
        indices[count] = index;
        if (
          count >= list.count ||
          a[k] !== id ||
          a[k + 1] !== x ||
          a[k + 2] !== y ||
          a[k + 3] !== z ||
          a[k + 4] !== r ||
          a[k + 5] !== cast
        ) {
          const j = edits++ * 7;
          records[j] = count;
          records[j + 1] = id;
          records[j + 2] = x;
          records[j + 3] = y;
          records[j + 4] = z;
          records[j + 5] = r;
          records[j + 6] = cast;
        }
        count++;
      } else {
        const matrix = o.matrixWorld.elements;
        if (matrix.length !== 16) continue;
        indices[count] = index;
        const j = count++ * 21;
        records[j] = sphere.center.x;
        records[j + 1] = sphere.center.y;
        records[j + 2] = sphere.center.z;
        records[j + 3] = sphere.radius;
        records[j + 4] = o.castShadow ? 1 : 0;
        records.set(matrix, j + 5);
      }
    }
    if (count < minCullBatch) return null;
    writePlanes(this.#planes, 0, camera);
    if (shadow) writePlanes(this.#planes, 24, shadow);
    const planes = shadow ? this.#planes : this.#planes.subarray(0, 24);
    const rows = records.subarray(0, retained ? edits * 7 : count * 21);
    let visible;
    if (retained) {
      // Commit the CPU mirror only after receiving the matching mask. On
      // failure, force a full replacement for the next successful frame.
      try {
        const selection = tree.cull(planes, count, rows, slot);
        visible = selection.mask;
        if (visible.length !== count) throw Error('Tide3D: invalid render world mask');
        for (let i = 0; i < rows.length; i += 7) {
          const k = rows[i] * 6;
          for (let j = 0; j < 6; j++) list.rows[k + j] = rows[i + j + 1];
        }
        list.count = count;
        counters.renderWorldTests = count - selection.unresolved;
        counters.renderWorldFallbacks = selection.unresolved;
        counters.renderWorldEdits = edits;
        counters.renderWorldTransforms = selection.transformed;
      } catch (error) {
        this.#lists.delete(tree);
        throw error;
      }
    } else {
      visible = backend.cullSpheres(planes, rows);
      if (visible.length !== count) throw Error('Tide3D: invalid native visibility result');
    }
    counters.nativeCullTests = retained ? counters.renderWorldTests : count;
    counters.nativeCullBytes = planes.byteLength + rows.byteLength + visible.byteLength;
    counters.transferBytes += counters.nativeCullBytes;
    counters.transferCalls++;

    // 0 = JS path (including expanded primitives), 1 = retained, 2 = culled.
    if (this.#result.length < objects.length) this.#result = new Uint8Array(indices.length);
    const result = this.#result;
    result.fill(0, 0, objects.length);
    for (let i = 0; i < count; i++) result[indices[i]] = retained ? visible[i] : visible[i] ? 1 : 2;
    return result;
  }
}
