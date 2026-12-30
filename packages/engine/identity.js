import { Object3D, Vector3 } from '@tide3d/three';

const traversal = Object3D.prototype.traverse;

// SceneState v1 uses positive, exactly representable Float32 IDs. Never recycle
// a number in the same game: a detached object may return after many levels.
// Only live registrants (level, physics) retain strong node references.
export class ObjectIds {
  #ids = new WeakMap();
  #next = 1;
  #preflights = new WeakMap();

  live() {
    if (!this.#ids) throw Error('Scene identity disposed');
  }

  get(object) {
    this.live();
    return this.#ids.get(object);
  }

  // Only a complete native transform order covers *all* potential owners,
  // including hidden nodes and groups without a draw. The weak key dies
  // with the transform subscription, even when a level is never drawn again.
  preflight(root, report) {
    const batch = globalThis.__tideHost?.materialPreflight;
    if (!batch) return false;
    this.live();
    const owner = root.__tideHandle?.owner;
    const nodes = owner?.nodes;
    if (!nodes || nodes[0] !== root || owner.branches.length) return false;
    // Only the material bindings are cached. Their values, array slots and
    // the public walk order remain live even when .version never changes.
    const previous = this.#preflights.get(nodes);
    const plan = previous ?? Object.create(null);
    // A getter can add or detach a branch during validation. Publish issues
    // only if the original owner survives, otherwise redo the public walk.
    let issues;
    const record = (...issue) => (issues ??= []).push(issue);
    const identify = (object) => this.id(object);
    const valid = batch(nodes, traversal, !!previous, this.#ids, this.#ids.has, identify, record, plan);
    if (!valid || owner.nodes !== nodes || owner.branches.length) {
      // A traversal override can outlive the native order. Do not retain
      // obsolete material references while falling back to the public walk.
      this.#preflights.delete(nodes);
      return false;
    }
    if (!previous) this.#preflights.set(nodes, plan);
    if (issues) for (const issue of issues) report(...issue);
    return true;
  }

  // Preflight still sees hidden subtrees and newly attached materials in
  // first-use order. Avoid the full ID lookup chain for established nodes.
  visitMaterials(root, check) {
    this.live();
    const ids = this.#ids;
    root.traverse((object) => {
      if (!ids.has(object)) this.id(object);
      const m = object.material;
      if (!m) return;
      if (!Array.isArray(m)) check(m, object);
      else for (let i = 0; i < m.length; i++) check(m[i], object);
    });
  }

  id(object) {
    const known = this.get(object);
    if (known !== undefined) return known;
    if (!object || typeof object !== 'object') throw TypeError('Expected an object for identity');
    if (this.#next > 0xffffff) throw RangeError('TIDE_SCENE_ID: exhausted 24-bit IDs');
    const id = this.#next++;
    this.#ids.set(object, id);
    return id;
  }

  dispose() {
    this.#ids = this.#preflights = undefined;
  }
}

// This is the query mirror only. It never drives rendering or advances physics.
// Retain only numeric rows, comparing the exact Float32 values sent to Rust.
export class SceneIdentity extends ObjectIds {
  #rows = new Map();

  dispose() {
    this.#rows.clear();
    super.dispose();
  }

  read(scene, tick, simulation) {
    this.live();
    const rows = new Map(),
      offsets = new Map();
    const changes = { added: [], updated: [], removed: [] };
    scene.traverse((object) => {
      if (object.matrixAutoUpdate) object.updateMatrix();
      const id = this.id(object);
      const parent = object === scene ? 0 : this.id(object.parent);
      const visible = Number(object.visible);
      // Inspection copies values. Keep native storage private until an
      // application actually takes a mutable reference to elements.
      const local = object.matrix.__tideMatrixStorage ?? object.matrix.elements;
      let row = this.#rows.get(id);
      if (
        !row ||
        row[2] !== parent ||
        row[3] !== visible ||
        local.some((value, i) => Math.fround(value) !== row[4 + i])
      ) {
        (row ? changes.updated : changes.added).push(id);
        row = new Float32Array([1, id, parent, visible, ...local]);
      }
      rows.set(id, row);
    });
    for (const id of this.#rows.keys()) if (!rows.has(id)) changes.removed.push(id);
    const upserts = changes.added.length + changes.updated.length;
    const removals = changes.removed.length;
    const batch = new Float32Array(2 + 20 * (upserts + removals));
    batch.set([1, tick]);
    let cursor = 2;
    for (const group of [changes.added, changes.updated]) {
      for (const id of group) {
        batch.set(rows.get(id), cursor);
        cursor += 20;
      }
    }
    for (const id of changes.removed) {
      batch[cursor] = 2;
      batch[cursor + 1] = id;
      cursor += 20;
    }

    // Only advance the diff baseline after Rust accepts the entire edit batch.
    simulation.syncScene(batch);
    this.#rows = rows;
    const data = simulation.sceneSnapshot();
    if (
      !(data instanceof Float32Array) ||
      data[0] !== 1 ||
      data[1] !== tick ||
      data[2] !== rows.size ||
      data.length !== 3 + rows.size * 19
    )
      throw new Error('TIDE_SCENE_BATCH: mismatched query result');
    for (let i = 3; i < data.length; i += 19) {
      const id = data[i];
      if (rows.get(id)?.[2] !== data[i + 1] || offsets.has(id))
        throw new Error('TIDE_SCENE_BATCH: mismatched scene node');
      offsets.set(id, i);
    }
    return {
      sceneSync: {
        visited: rows.size,
        upserts,
        removals,
        calls: 2,
        sentBytes: batch.byteLength,
        receivedBytes: data.byteLength,
        bytes: batch.byteLength + data.byteLength,
        changes,
      },
      visible(id) {
        return data[offsets.get(id) + 2] === 1;
      },
      position(id, target = new Vector3()) {
        if (!offsets.has(id)) throw new Error('TIDE_SCENE_ID: object is outside game.scene');
        // id, parent, effective visibility, then a column-major world matrix.
        return target.fromArray(data, offsets.get(id) + 3 + 12);
      },
    };
  }
}
