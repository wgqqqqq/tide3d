// Rust owns walkability. Only changed cells and the chosen path cross the bridge.
export class NavGrid {
  #grid;
  #width;
  #height;
  #revision = 0;
  #cell = new Uint32Array(1);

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

  #apply(indices, blocked) {
    if (!this.#grid) throw Error('NavGrid has been disposed');
    if (typeof blocked !== 'boolean') throw TypeError('Expected a boolean obstacle state');
    if (indices.length && this.#grid.setBlocked(indices, blocked)) this.#revision++;
    return this;
  }

  isBlocked(x, z) {
    const index = this.#index(x, z);
    return this.#grid.isBlocked(index);
  }

  setBlocked(x, z, blocked = true) {
    this.#cell[0] = this.#index(x, z);
    return this.#apply(this.#cell, blocked);
  }

  setBlockedCells(cells, blocked = true) {
    if (!Array.isArray(cells)) throw TypeError('Expected an array of [x, z] cells');
    const indices = new Uint32Array(cells.length);
    for (let i = 0; i < cells.length; i++) indices[i] = this.#index(cells[i]?.[0], cells[i]?.[1]);
    return this.#apply(indices, blocked);
  }

  path(from, to) {
    const start = this.#index(from?.[0], from?.[1]);
    const goal = this.#index(to?.[0], to?.[1]);
    const path = this.#grid.path(start, goal);
    if (!path.length) return null;
    return Array.from(path, (index) => [index % this.#width, Math.floor(index / this.#width)]);
  }

  dispose() {
    this.#grid?.free?.();
    this.#grid = null;
  }
}
