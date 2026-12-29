// Rust owns walkability. The SDK submits changed cells in batches.
export class NavGrid {
  #grid;
  #width;
  #height;
  #revision = 0;
  #cell = new Uint32Array(1);
  // Only cells covered by a live obstacle need a saved terrain bit. Rust
  // remains the authoritative source for queries and path searches.
  #cover = new Map();

  constructor(width, height) {
    if (
      !Number.isSafeInteger(width) ||
      !Number.isSafeInteger(height) ||
      width <= 0 ||
      height <= 0 ||
      width * height > 1048576
    )
      throw RangeError('NavGrid needs positive integer dimensions with at most 1048576 cells');
    this.#width = width;
    this.#height = height;
    const simulation = globalThis.__tideHost?.createSimulation?.();
    try {
      if (!simulation?.createNavGrid)
        throw Error('TIDE_MISSING_NAVIGATION: rebuild the Tide3D game host');
      this.#grid = simulation.createNavGrid(width, height);
    } finally {
      // The fresh simulation is just a factory. The grid owns its own handle.
      simulation?.free?.();
    }
  }

  get width() {
    return this.#width;
  }
  get height() {
    return this.#height;
  }
  get revision() {
    return this.#revision;
  }

  #index(x, z) {
    if (!this.#grid) throw Error('NavGrid has been disposed');
    if (
      !Number.isInteger(x) ||
      x < 0 ||
      x >= this.#width ||
      !Number.isInteger(z) ||
      z < 0 ||
      z >= this.#height
    )
      throw RangeError('Expected an integer cell inside the navigation grid');
    return z * this.#width + x;
  }

  #indices(cells) {
    if (!this.#grid) throw Error('NavGrid has been disposed');
    if (!Array.isArray(cells)) throw TypeError('Expected an array of [x, z] cells');
    const indices = new Uint32Array(cells.length);
    for (let i = 0; i < cells.length; i++) indices[i] = this.#index(cells[i]?.[0], cells[i]?.[1]);
    return indices;
  }

  #apply(indices, blocked) {
    if (indices.length && this.#grid.setBlocked(indices, blocked)) this.#revision++;
  }

  #paint(indices, blocked) {
    if (typeof blocked !== 'boolean') throw TypeError('Expected a boolean obstacle state');
    if (this.#cover.size) {
      indices = indices.filter((index) => {
        const cover = this.#cover.get(index);
        if (!cover) return true;
        cover.terrain = blocked;
        return false;
      });
    }
    this.#apply(indices, blocked);
    return this;
  }

  isBlocked(x, z) {
    const index = this.#index(x, z);
    return this.#grid.isBlocked(index);
  }

  setBlocked(x, z, blocked = true) {
    this.#cell[0] = this.#index(x, z);
    return this.#paint(this.#cell, blocked);
  }

  setBlockedCells(cells, blocked = true) {
    return this.#paint(this.#indices(cells), blocked);
  }

  #toggle(indices, enabled) {
    const changed = indices.filter((index) => {
      const cover = this.#cover.get(index);
      if (enabled) {
        if (cover) {
          cover.count++;
          return false;
        }
        const terrain = this.#grid.isBlocked(index);
        this.#cover.set(index, { count: 1, terrain });
        return !terrain;
      }
      if (--cover.count) return false;
      this.#cover.delete(index);
      return !cover.terrain;
    });
    this.#apply(changed, enabled);
  }

  obstacle(cells, enabled = true) {
    const footprint = this.#indices(cells);
    if (!footprint.length) throw RangeError('Grid obstacle needs at least one cell');
    let indices = Uint32Array.from(new Set(footprint));
    let grid = this;
    let active = false;
    const handle = {
      get enabled() {
        return active && !!grid.#grid;
      },
      setEnabled(value) {
        if (!grid || !grid.#grid) throw Error('Grid obstacle disposed');
        if (typeof value !== 'boolean') throw TypeError('Expected a boolean obstacle state');
        if (value === active) return;
        grid.#toggle(indices, value);
        active = value;
      },
      dispose() {
        if (!grid) return;
        if (active && grid.#grid) grid.#toggle(indices, false);
        active = false;
        grid = null;
        indices = null;
      },
    };
    handle.setEnabled(enabled);
    return handle;
  }

  path(from, to) {
    const start = this.#index(from?.[0], from?.[1]);
    const goal = this.#index(to?.[0], to?.[1]);
    const path = this.#grid.path(start, goal);
    if (!path.length) return null;
    return Array.from(path, (index) => [index % this.#width, Math.floor(index / this.#width)]);
  }

  pathToAdjacent(from, target) {
    // Keep the goal blocked. Equal-length approaches prefer +X, +Z, -X, -Z.
    const [x, z] = target;
    this.#index(x, z);
    this.#index(from?.[0], from?.[1]);
    let best = null;
    for (const [i, j] of [
      [x + 1, z],
      [x, z + 1],
      [x - 1, z],
      [x, z - 1],
    ]) {
      if (i < 0 || i >= this.#width || j < 0 || j >= this.#height) continue;
      const route = this.path(from, [i, j]);
      if (route && (!best || route.length < best.length)) best = route;
      if (best?.length === 1) break;
    }
    return best;
  }

  dispose() {
    this.#cover.clear();
    this.#grid?.free?.();
    this.#grid = null;
  }
}
