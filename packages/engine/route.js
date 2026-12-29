import { Vector3 } from '@tide3d/three';

function finite(n, label) {
  if (!Number.isFinite(n)) throw new RangeError('Expected finite ' + label);
  return n;
}

function checkPoint(p) {
  if (!p?.isVector3 || ![p.x, p.y, p.z].every(Number.isFinite))
    throw new TypeError('Expected a finite Vector3');
}

function mod(n, length) {
  const r = n % length;
  return r < 0 ? r + length : r || 0;
}

// One arc-length table for scenery, vehicles and point queries. Store samples,
// not the author's live curve: its controls may change during the game.
export class Route {
  #points;
  #step;
  #length;
  #closed;

  constructor(curve, { segments = 512, tangentStep, closed = curve?.closed ?? false } = {}) {
    if (!curve?.getLength || !curve.getPointAt) throw new TypeError('Expected a Three curve');
    if (typeof closed !== 'boolean') throw new TypeError('Expected boolean closed');
    if (!Number.isSafeInteger(segments) || segments < (closed ? 3 : 1))
      throw new RangeError('Expected a positive segment count (at least three for a loop)');
    this.#length = finite(curve.getLength(), 'route length');
    if (this.#length <= 0) throw new RangeError('Expected a positive route length');
    this.#closed = closed;
    this.#step = finite(tangentStep ?? this.length / segments, 'tangentStep');
    if (this.#step <= 0 || (closed && this.#step >= this.length / 2))
      throw new RangeError('Expected a positive tangentStep shorter than half a loop');
    this.#points = Array.from({ length: segments + 1 }, (_, i) => {
      const p = curve.getPointAt(i / segments);
      checkPoint(p);
      return p.clone();
    });
    if (closed) {
      const first = this.#points[0];
      if (first.distanceTo(this.#points[segments]) > this.length * 1e-7)
        throw new RangeError('Closed route endpoints must coincide');
      this.#points[segments] = first;
    }
  }

  get length() {
    return this.#length;
  }

  get closed() {
    return this.#closed;
  }

  get segments() {
    return this.#points.length - 1;
  }

  get tangentStep() {
    return this.#step;
  }

  #station(s) {
    finite(s, 'route position');
    return this.closed ? mod(s, this.length) : Math.max(0, Math.min(s, this.length));
  }

  gap(a, b) {
    const d = this.#station(a) - this.#station(b);
    if (!this.closed) return d;
    const half = this.length * 0.5;
    return d < -half ? d + this.length : d >= half ? d - this.length : d;
  }

  center(s) {
    const n = this.segments;
    const j = (this.#station(s) * n) / this.length;
    const i = Math.min(n - 1, Math.floor(j));
    return this.#points[i].clone().lerp(this.#points[i + 1], j - i);
  }

  frame(s) {
    s = this.#station(s);
    const position = this.center(s);
    const forward = this.center(s + this.#step)
      .sub(this.center(s - this.#step))
      .normalize();
    const right = new Vector3(-forward.z, 0, forward.x).normalize();
    if (!right.lengthSq()) throw new RangeError('Route needs a nonvertical tangent');
    return {
      s,
      position,
      forward,
      right,
      yaw: Math.atan2(-forward.x, -forward.z),
      pitch: Math.atan2(forward.y, Math.hypot(forward.x, forward.z)),
      point(x = 0, y = 0, z = 0) {
        return new Vector3(
          position.x + x * right.x - z * forward.x,
          position.y + y - z * forward.y,
          position.z + x * right.z - z * forward.z,
        );
      },
    };
  }

  pose(object, s, x = 0, height = 0, slip = 0) {
    const f = this.frame(s);
    object.position.copy(f.point(x, height));
    object.rotation.set(f.pitch, f.yaw + slip, 0, 'YXZ');
    return object;
  }

  nearest(point) {
    checkPoint(point);
    const delta = new Vector3();
    const offset = new Vector3();
    const n = this.segments;
    let best = Infinity;
    let sample = 0;
    for (let i = 0; i < n; i++) {
      const a = this.#points[i];
      delta.subVectors(this.#points[i + 1], a);
      offset.subVectors(point, a);
      const t = Math.max(0, Math.min(1, offset.dot(delta) / (delta.lengthSq() || 1)));
      const d2 = offset.addScaledVector(delta, -t).lengthSq();
      if (d2 < best) {
        best = d2;
        sample = i + t;
      }
    }
    const { s, position, right } = this.frame((sample * this.length) / n);
    return {
      s,
      position,
      x: offset.subVectors(point, position).dot(right),
      distance: Math.sqrt(best),
    };
  }

  each({ count, start = 0, span = this.length }, visit) {
    if (!Number.isSafeInteger(count) || count < 0)
      throw new RangeError('Expected nonnegative count');
    finite(start, 'start');
    finite(span, 'span');
    for (let i = 0; i < count; i++) visit(this.frame(start + (i * span) / count), i);
  }
}
