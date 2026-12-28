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
    // A restored object can already be partway along the first walkable edge.
    // Continue forward only on that edge. A turn still goes via the centre.
    if (this.#route?.length > 1) {
      const [[ax, az], [bx, bz]] = this.#route;
      const dx = p.x - (this.#x + ax * this.#scale);
      const dz = p.z - (this.#z + az * this.#scale);
      if ((dz === 0 && dx * (bx - ax) > 0) || (dx === 0 && dz * (bz - az) > 0)) this.#i = 1;
    }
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

// Walk the cells crossed by a segment between cell centres. Check both
// neighbours on a corner crossing so dialogue and melee cannot cut a wall.
export function clear(grid, [x, z], [endX, endZ]) {
  const dx = Math.abs(endX - x),
    dz = Math.abs(endZ - z);
  const sx = Math.sign(endX - x),
    sz = Math.sign(endZ - z);
  let i = 0,
    j = 0;
  if (grid.isBlocked(x, z)) return false;
  while (i < dx || j < dz) {
    const d = (2 * i + 1) * dz - (2 * j + 1) * dx;
    if (!d && (grid.isBlocked(x + sx, z) || grid.isBlocked(x, z + sz))) return false;
    if (d <= 0) {
      x += sx;
      i++;
    }
    if (d >= 0) {
      z += sz;
      j++;
    }
    if (grid.isBlocked(x, z)) return false;
  }
  return true;
}
