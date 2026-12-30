import { Resource, disposeAll, syncAsset } from './resource.js';

function radii(near, far) {
  if (
    !Number.isInteger(near) ||
    near < -1 ||
    !Number.isInteger(far) ||
    far < 0 ||
    far > 255 ||
    far < near
  )
    throw RangeError('Expected partition radii -1 <= near <= far and 0 <= far <= 255');
}

// Match the f64 floor rule used by PartitionIndex. Never round to f32 at a
// boundary. Checking the focus costs no packet or bridge call within a cell.
function axis(at, origin, size, radius) {
  if (!Number.isFinite(at)) throw RangeError('Expected a finite partition point');
  const index = Math.floor((at - origin) / size);
  if (index < -2147483648 + radius || index > 2147483647 - radius)
    throw RangeError('Partition outside the supported XZ range');
  return index;
}

export class WorldPartition {
  #size;
  #ox;
  #oz;
  #near;
  #far;
  #items;
  #mount;
  #index;
  #live = new Map();
  #last;
  #busy = false;
  #loaded = 0;
  #retired = 0;
  #updates = 0;

  constructor({ cellSize, origin = [0, 0], near = 0, far = Math.max(1, near), items, mount }) {
    radii(near, far);
    if (
      !Number.isFinite(cellSize) ||
      cellSize <= 0 ||
      !Array.isArray(origin) ||
      origin.length !== 2 ||
      !origin.every(Number.isFinite)
    )
      throw RangeError('Invalid partition size or origin');
    if (!Array.isArray(items) || typeof mount !== 'function')
      throw TypeError('Expected partition items and a synchronous mount callback');
    this.#size = cellSize;
    [this.#ox, this.#oz] = origin;
    this.#near = near;
    this.#far = far;
    this.#items = items.slice();
    this.#mount = mount;
    const points = new Float64Array(items.length * 2);
    for (let i = 0; i < items.length; i++) {
      const { x, z } = items[i];
      if (!Number.isFinite(x) || !Number.isFinite(z))
        throw RangeError('Invalid partition item ' + i);
      points[i * 2] = x;
      points[i * 2 + 1] = z;
    }
    const simulation = globalThis.__tideHost?.createSimulation?.();
    try {
      if (!simulation?.createPartition)
        throw Error('TIDE_MISSING_PARTITION: rebuild the Tide3D host');
      this.#index = simulation.createPartition(new Float64Array([cellSize, ...origin]), points);
    } finally {
      simulation?.free?.();
    }
  }

  cellAt(point) {
    if (!this.#index) throw Error('WorldPartition disposed');
    const pair = Array.isArray(point);
    const x = axis(pair ? point[0] : point.x, this.#ox, this.#size, 0);
    const z = axis(pair ? point[1] : point.z, this.#oz, this.#size, 0);
    return x + ',' + z;
  }

  update(point, options) {
    if (!this.#index || this.#busy) throw Error('WorldPartition disposed or busy');
    const near = options?.near ?? this.#near,
      far = options?.far ?? this.#far;
    if (options) radii(near, far);
    const pair = Array.isArray(point);
    const px = pair ? point[0] : point.x,
      pz = pair ? point[1] : point.z;
    const x = axis(px, this.#ox, this.#size, far),
      z = axis(pz, this.#oz, this.#size, far);
    const last = this.#last;
    if (last && last.x === x && last.z === z && last.near === near && last.far === far) return false;
    const view = [px, pz, near, far];
    const rows = this.#index.plan(new Float64Array(last ? view.concat(last.view) : view));
    this.#busy = true;
    try {
      this.#apply(rows, { x, z, near, far, view });
      return true;
    } finally {
      this.#busy = false;
    }
  }

  #apply(rows, next) {
    const added = [],
      removed = [],
      created = [];
    try {
      for (let i = 0; i < rows.length; ) {
        const x = rows[i++],
          z = rows[i++],
          tier = rows[i++],
          count = rows[i++];
        const key = x + ',' + z;
        const old = this.#live.get(key);
        if (old) removed.push(old);
        if (!tier) continue;
        const items = new Array(count);
        for (let j = 0; j < count; j++) items[j] = this.#items[rows[i++]];
        const detail = tier === 1 ? 'near' : 'far';
        const handle = syncAsset(this.#mount({ x, z, key, detail, items }));
        if (typeof handle?.dispose !== 'function')
          throw TypeError('Partition mount must return a disposable object');
        const owner = new Resource(handle, (h) => h.dispose());
        created.push(owner);
        added.push({ key, detail, owner });
      }
    } catch (error) {
      disposeAll(created.reverse(), 'Partition mount and rollback failed', error);
    }
    // Commit only after all replacements are ready. If a destructor throws,
    // still release the others and retain the correct new view for retries.
    for (const old of removed) this.#live.delete(old.key);
    for (const cell of added) this.#live.set(cell.key, cell);
    this.#last = next;
    this.#updates++;
    this.#retired += removed.length;
    this.#loaded += added.length;
    disposeAll(
      removed.map((cell) => cell.owner),
      'Partition release failed',
    );
  }

  get stats() {
    const near = [],
      far = [];
    for (const { key, detail } of this.#live.values()) (detail === 'near' ? near : far).push(key);
    return {
      near: near.sort(),
      far: far.sort(),
      loaded: this.#loaded,
      retired: this.#retired,
      updates: this.#updates,
    };
  }

  dispose() {
    if (!this.#index) return;
    if (this.#busy) throw Error('WorldPartition busy');
    const index = this.#index;
    this.#index = this.#mount = this.#items = this.#last = undefined;
    const owners = Array.from(this.#live.values(), (v) => v.owner);
    this.#live.clear();
    this.#retired += owners.length;
    try {
      disposeAll(owners, 'Partition disposal failed');
    } finally {
      index.free?.();
    }
  }
}
