// Parent-local XZ movement for a script-owned object. Do not also attach a
// dynamic body or a second motion controller to this object.
export class GridNavigator {
  #object;
  #grid;
  #x;
  #z;
  #scale;
  #speed;
  #goal;
  #route;
  #revision;
  #anchor;
  #i = 0;
  #status = 'idle';

  constructor(object, grid, { origin = [0, 0], cellSize = 1, speed = 1 } = {}) {
    if (
      !object?.isObject3D ||
      typeof grid?.path !== 'function' ||
      !Number.isFinite(cellSize) ||
      cellSize <= 0 ||
      !Number.isFinite(speed) ||
      speed <= 0 ||
      origin.length !== 2 ||
      !origin.every(Number.isFinite)
    ) {
      throw new TypeError(
        'Expected an Object3D, grid, finite origin and positive cell size and speed',
      );
    }
    this.#object = object;
    this.#grid = grid;
    [this.#x, this.#z] = origin;
    this.#scale = cellSize;
    this.#speed = speed;
  }

  get status() {
    return this.#status;
  }
  #cell(x, z) {
    if (!Number.isFinite(x) || !Number.isFinite(z)) throw RangeError('Expected finite coordinates');
    const a = Math.round((x - this.#x) / this.#scale),
      b = Math.round((z - this.#z) / this.#scale);
    if (!(a >= 0 && a < this.#grid.width && b >= 0 && b < this.#grid.height))
      throw RangeError('Position outside navigation grid');
    return [a, b];
  }

  moveTo(x, z) {
    const goal = this.#cell(x, z);
    const p = this.#object.position;
    this.#anchor = this.#cell(p.x, p.z);
    this.#goal = goal;
    this.#plan();
    return this;
  }
  #plan() {
    // Re-enter the current cell through its centre after a reroute.
    // Starting from the last reached centre avoids cutting blocked corners.
    this.#route = this.#grid.path(this.#anchor, this.#goal);
    this.#revision = this.#grid.revision;
    this.#i = 0;
    this.#status = this.#route ? 'moving' : 'blocked';
  }
  stop() {
    this.#route = this.#goal = null;
    this.#status = 'idle';
  }
  update(delta) {
    if (!Number.isFinite(delta) || delta < 0)
      throw RangeError('Expected a nonnegative step in seconds');
    if (!this.#goal) return this.status;
    if (this.#revision !== this.#grid.revision) this.#plan();
    if (!this.#route) return this.status;
    let remaining = delta * this.#speed;
    const p = this.#object.position;
    while (this.#i < this.#route.length) {
      const cell = this.#route[this.#i];
      const x = this.#x + cell[0] * this.#scale,
        z = this.#z + cell[1] * this.#scale;
      const dx = x - p.x,
        dz = z - p.z,
        d = Math.hypot(dx, dz);
      if (d > remaining) {
        p.x += dx * (remaining / d);
        p.z += dz * (remaining / d);
        return this.status;
      }
      remaining -= d;
      p.x = x;
      p.z = z;
      this.#anchor = cell;
      this.#i++;
    }
    this.#goal = this.#route = null;
    return (this.#status = 'arrived');
  }
}
