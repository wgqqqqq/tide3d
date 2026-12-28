// Keep the public Object3D graph authoritative. Only the renderer's implicit
// matrix update is accelerated. Explicit updates and queries remain immediate.
import {
  Object3D,
  Camera,
  SkinnedMesh,
  Matrix4,
  AttachedBindMode,
  DetachedBindMode,
} from './three.core.js';

const ordinary = Object3D.prototype.updateMatrixWorld;
const compose = Object3D.prototype.updateMatrix;
const camera = Camera.prototype.updateMatrixWorld;
const skin = SkinnedMesh.prototype.updateMatrixWorld;

function builtInBranch(node) {
  const method = node.updateMatrixWorld;
  if (
    node.updateMatrix !== compose ||
    !(
      method === ordinary ||
      (node.isCamera && method === camera) ||
      (node.isSkinnedMesh && method === skin)
    )
  )
    return false;
  return node.children.every(builtInBranch);
}

function builtInBranches(branches, skins = []) {
  for (const mesh of skins)
    if (
      !mesh.isSkinnedMesh ||
      (mesh.bindMode !== AttachedBindMode && mesh.bindMode !== DetachedBindMode) ||
      mesh.bindMatrixInverse?.copy !== Matrix4.prototype.copy ||
      mesh.bindMatrixInverse?.invert !== Matrix4.prototype.invert
    )
      return false;
  return branches.every(builtInBranch);
}

function grow(array, min) {
  if (array.length >= min) return array;
  const next = new Float64Array(Math.max(min, array.length * 2, 256));
  next.set(array);
  return next;
}

// A copy is intentional: game code retains the same Matrix4 and elements
// references, and may have called updateWorldMatrix or edited them in between.
function restore(a, b, i) {
  a[0] = b[i];
  a[1] = b[i + 1];
  a[2] = b[i + 2];
  a[3] = b[i + 3];
  a[4] = b[i + 4];
  a[5] = b[i + 5];
  a[6] = b[i + 6];
  a[7] = b[i + 7];
  a[8] = b[i + 8];
  a[9] = b[i + 9];
  a[10] = b[i + 10];
  a[11] = b[i + 11];
  a[12] = b[i + 12];
  a[13] = b[i + 13];
  a[14] = b[i + 14];
  a[15] = b[i + 15];
}

// Main draw and offscreen passes can alternate a world with many UI scenes.
// Keep their native states independent and release them with the public roots.
export class TransformSync {
  #roots = new WeakMap();

  nativeTree(scene) {
    return this.#roots.get(scene)?.nativeTree();
  }

  update(backend, scene) {
    let state = this.#roots.get(scene);
    if (!state) this.#roots.set(scene, (state = new SceneTransforms()));
    return state.update(backend, scene);
  }
}

// A subscription is local to this QuickJS context. It stores an index into
// the native tree, never a second copy of its transforms. A new owner (for
// example a different renderer) invalidates the previous subscription.
class Subscription {
  constructor(owner, slot) {
    this.owner = owner;
    this.slot = slot;
  }

  touch() {
    this.owner.dirty?.add(this.slot);
  }

  expose() {
    // Retained arrays can be edited again without another public getter.
    this.owner.check?.add(this.slot);
  }

  reset() {
    this.owner.release();
  }
}

// Share the property functions across the entire scene. The backing fields
// live on the original three.js object and remain synchronously observable.
function observed(fields, transform = false) {
  const properties = {};
  for (const key of fields) {
    const value = Symbol(key);
    properties[key] = {
      value,
      descriptor: {
        configurable: true,
        enumerable: true,
        get() {
          return this[value];
        },
        set(v) {
          if (Object.is(this[value], v)) return;
          this[value] = v;
          if (transform) this.__tideHandle.touch();
          else if (key === 'matrixWorldNeedsUpdate') {
            if (v) this.__tideHandle.touch();
          } else this.__tideHandle.reset();
        },
      },
    };
  }
  return properties;
}

const vectorFields = observed(['x', 'y', 'z'], true);
const rotationFields = observed(['_x', '_y', '_z', '_w'], true);
const nodeFields = observed([
  'parent',
  'children',
  'matrixAutoUpdate',
  'matrixWorldAutoUpdate',
  'matrixWorldNeedsUpdate',
  'matrix',
  'matrixWorld',
  'pivot',
]);

function subscribe(object, handle, fields) {
  const old = object.__tideHandle;
  if (old) {
    if (!(old instanceof Subscription) || old.owner === handle.owner) return false;
    old.reset();
    object.__tideHandle = handle;
    return true;
  }
  if (!Object.isExtensible(object)) return false;
  if (fields) {
    for (const key in fields) {
      const d = Object.getOwnPropertyDescriptor(object, key);
      if (!d?.configurable || !d.writable || !d.enumerable) return false;
    }
  }
  Object.defineProperty(object, '__tideHandle', { writable: true, value: handle });
  if (fields) {
    for (const key in fields) {
      const { value, descriptor } = fields[key];
      Object.defineProperty(object, value, { writable: true, value: object[key] });
      Object.defineProperty(object, key, descriptor);
    }
  }
  return true;
}

let hooked = false;
function watchOverrides() {
  if (hooked) return;
  hooked = true;
  for (const [prototype, name] of [
    [Object3D.prototype, 'updateMatrix'],
    [Object3D.prototype, 'updateMatrixWorld'],
    [SkinnedMesh.prototype, 'updateMatrixWorld'],
  ]) {
    const method = prototype[name];
    Object.defineProperty(prototype, name, {
      configurable: true,
      get() {
        return method;
      },
      set(value) {
        this.__tideHandle?.reset();
        Object.defineProperty(this, name, {
          configurable: true,
          enumerable: this !== prototype,
          writable: true,
          value,
        });
      },
    });
  }
}

function automatic(node) {
  return (
    (node.updateMatrixWorld === ordinary || node.updateMatrixWorld === skin) &&
    node.updateMatrix === compose &&
    node.matrixAutoUpdate &&
    node.matrixWorldAutoUpdate &&
    node.pivot === null
  );
}

class SceneOwner {
  dirty = new Set();
  check = new Set();

  bind(result) {
    watchOverrides();
    this.nodes = result.slots;
    this.branches = result.branches;
    this.skins = result.skins;
    for (let i = 0; i < this.nodes.length; i++) {
      const node = this.nodes[i];
      const token = new Subscription(this, i);
      if (
        !subscribe(node, token, nodeFields) ||
        !subscribe(node.position, token, vectorFields) ||
        !subscribe(node.scale, token, vectorFields) ||
        !subscribe(node.quaternion, token, rotationFields) ||
        !subscribe(node.matrix, token) ||
        !subscribe(node.matrixWorld, token)
      ) {
        this.release();
        return false;
      }
      if (
        !node.matrix.__tideMatrixStorage ||
        !node.matrixWorld.__tideMatrixStorage ||
        node.isSkinnedMesh ||
        Object.hasOwn(node, 'updateMatrixWorld') ||
        Object.hasOwn(node, 'updateMatrix')
      )
        token.expose();
    }
    return true;
  }

  release() {
    // A detached branch or a retained Vector3 must not pin the old scene.
    this.nodes = this.branches = this.skins = this.dirty = this.check = null;
  }

  update(tree) {
    if (
      !this.nodes ||
      Object3D.prototype.updateMatrix !== compose ||
      Object3D.prototype.updateMatrixWorld !== ordinary ||
      SkinnedMesh.prototype.updateMatrixWorld !== skin ||
      this.branches.some(automatic) ||
      !builtInBranches(this.branches, this.skins)
    )
      return null;
    const dirty = Array.from(this.dirty);
    this.dirty.clear();
    const result = tree.delta(this.nodes, dirty, Array.from(this.check));
    if (!result || !this.nodes) return null;
    result.branches = this.branches;
    result.skins = this.skins;
    return result;
  }
}

class SceneTransforms {
  #owner;
  #unsupported = false;
  #tree;

  nativeTree() {
    return this.#tree;
  }
  #nodes = [];
  #fallback = [];
  #local = new Float64Array(0);
  #matrices = new Float64Array(0);
  #changes = new Float64Array(0);
  #written = 0;
  #count = 0;

  #collect(node, parent) {
    const method = node.updateMatrixWorld;
    if (
      method !== ordinary ||
      node.updateMatrix !== compose ||
      !node.matrixAutoUpdate ||
      node.matrixWorldAutoUpdate !== true ||
      node.pivot != null
    ) {
      // Built-in cameras and skins also derive an inverse matrix. Process their
      // branches via three.js after restoring all accelerated ancestors.
      if (parent !== -1 && builtInBranch(node)) {
        this.#fallback.push(node);
        return true;
      }
      // An arbitrary override may observe siblings or change the hierarchy.
      // No Matrix4 has been touched yet; restart in normal traversal order.
      return false;
    }
    const index = this.#nodes.length;
    this.#nodes.push(node);
    const i = index * 11;
    let a = this.#local;
    if (i + 11 > a.length) a = this.#local = grow(a, i + 11);
    const p = node.position,
      q = node.quaternion,
      s = node.scale;
    if (
      index >= this.#count ||
      a[i] !== parent ||
      a[i + 1] !== p.x ||
      a[i + 2] !== p.y ||
      a[i + 3] !== p.z ||
      a[i + 4] !== q._x ||
      a[i + 5] !== q._y ||
      a[i + 6] !== q._z ||
      a[i + 7] !== q._w ||
      a[i + 8] !== s.x ||
      a[i + 9] !== s.y ||
      a[i + 10] !== s.z
    ) {
      // Keep JS coercion and non-finite transforms on the ordinary path.
      if (
        !Number.isFinite(p.x) ||
        !Number.isFinite(p.y) ||
        !Number.isFinite(p.z) ||
        !Number.isFinite(q._x) ||
        !Number.isFinite(q._y) ||
        !Number.isFinite(q._z) ||
        !Number.isFinite(q._w) ||
        !Number.isFinite(s.x) ||
        !Number.isFinite(s.y) ||
        !Number.isFinite(s.z)
      )
        return false;
      const j = this.#written;
      const changes = (this.#changes = grow(this.#changes, j + 12));
      changes[j] = index;
      changes[j + 1] = a[i] = parent;
      changes[j + 2] = a[i + 1] = p.x;
      changes[j + 3] = a[i + 2] = p.y;
      changes[j + 4] = a[i + 3] = p.z;
      changes[j + 5] = a[i + 4] = q._x;
      changes[j + 6] = a[i + 5] = q._y;
      changes[j + 7] = a[i + 6] = q._z;
      changes[j + 8] = a[i + 7] = q._w;
      changes[j + 9] = a[i + 8] = s.x;
      changes[j + 10] = a[i + 9] = s.y;
      changes[j + 11] = a[i + 10] = s.z;
      this.#written += 12;
    }
    const children = node.children;
    for (let k = 0; k < children.length; k++) {
      if (children[k].parent !== node || !this.#collect(children[k], index)) return false;
    }
    return true;
  }

  update(backend, scene) {
    const stats = {
      matrixPath: 'manual',
      matrixNativeScan: false,
      matrixSkins: 0,
      matrixWrites: 0,
      matrixChecks: 0,
      matrixEdits: 0,
      matrixVisited: 0,
      matrixNodes: 0,
      matrixScanned: 0,
      matrixRetained: 0,
      matrixIdlePasses: 0,
      matrixSparsePasses: 0,
      matrixBitsetPasses: 0,
      matrixFullPasses: 0,
      matrixUpdates: 0,
      matrixBytes: 0,
      matrixFallbacks: 0,
      matrixCalls: 0,
    };
    if (!scene.matrixWorldAutoUpdate) return stats;
    if (backend.createTransformTree && scene.parent === null) {
      this.#tree ??= backend.createTransformTree();
      if (this.#tree.scan) {
        stats.matrixCalls = 1;
        let result;
        try {
          result = this.#owner?.update(this.#tree);
          if (!result) {
            this.#owner?.release();
            this.#owner = null;
            const retain =
              !!this.#tree.delta &&
              !this.#unsupported &&
              Object.hasOwn(scene.matrix, '__tideMatrixStorage');
            result = this.#tree.scan(scene, ordinary, compose, builtInBranches, skin, retain);
            if (result?.slots) {
              this.#owner = new SceneOwner();
              if (!this.#owner.bind(result)) this.#unsupported = true;
            }
          }
        } catch (error) {
          this.#owner?.release();
          throw error;
        }
        if (result) {
          stats.matrixPath = 'rust';
          stats.matrixNativeScan = true;
          stats.matrixNodes = result.nodes;
          if (result.schedule === 'idle') stats.matrixIdlePasses = 1;
          else if (result.schedule === 'sparse') stats.matrixSparsePasses = 1;
          else if (result.schedule === 'bitset') stats.matrixBitsetPasses = 1;
          else stats.matrixFullPasses = 1;
          stats.matrixScanned = result.scanned ?? result.nodes;
          stats.matrixRetained = result.nodes - stats.matrixScanned;
          stats.matrixUpdates = result.updates;
          stats.matrixFallbacks = result.branches.length;
          stats.matrixWrites = result.writes;
          stats.matrixChecks = result.checks ?? result.nodes * 32;
          stats.matrixEdits = result.edits ?? result.updates;
          stats.matrixVisited = result.visited ?? result.nodes;
          for (const node of result.branches) node.updateMatrixWorld(true);
          // Keep three.core's exact inverse, including singular matrices.
          // Descendant transforms and all deferred branches are ready here.
          for (let i = (result.skins?.length ?? 0) - 1; i >= 0; i--) {
            const node = result.skins[i];
            node.bindMatrixInverse
              .copy(node.bindMode === AttachedBindMode ? node.matrixWorld : node.bindMatrix)
              .invert();
          }
          stats.matrixSkins = result.skins?.length ?? 0;
          return stats;
        }
        stats.matrixPath = 'js';
        stats.matrixFallbacks = 1;
        scene.updateMatrixWorld();
        return stats;
      }
    }
    if (!backend.createTransformTree || scene.parent !== null || !this.#collect(scene, -1)) {
      this.#count = 0;
      this.#nodes.length = this.#fallback.length = this.#written = 0;
      scene.updateMatrixWorld();
      stats.matrixPath = 'js';
      stats.matrixFallbacks = 1;
      return stats;
    }
    const n = this.#nodes.length;
    stats.matrixPath = 'rust';
    stats.matrixNodes = stats.matrixScanned = n;
    stats.matrixFallbacks = this.#fallback.length;
    try {
      const cache = (this.#matrices = grow(this.#matrices, n * 32));
      if (this.#written || n !== this.#count) {
        const input = this.#changes.subarray(0, this.#written);
        const output = this.#tree.update(n, input);
        stats.matrixUpdates = output.length / 33;
        stats.matrixBytes = input.byteLength + output.byteLength;
        stats.matrixCalls = 1;
        for (let i = 0; i < output.length; i += 33) {
          const j = output[i] * 32;
          restoreOffset(cache, j, output, i + 1);
        }
      }
      stats.matrixEdits = this.#written / 12;
      stats.matrixVisited = stats.matrixUpdates;
      stats.matrixWrites = 32 * n;
      for (let i = 0; i < n; i++) {
        const node = this.#nodes[i];
        restore(node.matrix.elements, cache, i * 32);
        restore(node.matrixWorld.elements, cache, i * 32 + 16);
        node.matrixWorldNeedsUpdate = false;
      }
      for (const node of this.#fallback) node.updateMatrixWorld(true);
      this.#count = n;
      return stats;
    } catch (error) {
      this.#count = 0;
      throw error;
    } finally {
      this.#nodes.length = this.#fallback.length = this.#written = 0;
    }
  }
}

function restoreOffset(cache, j, output, i) {
  for (let k = 0; k < 32; k++) cache[j + k] = output[i + k];
}
