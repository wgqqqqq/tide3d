// Independent JS control for the upstream three.js hosts. Store hot fields
// in typed arrays and repair the nearly sorted circular order in place.
const hz = 60;
function phase(s, length) {
  const p = s % length;
  return p < 0 ? p + length : p;
}
function distance(a, b, length) {
  const d = b - a;
  return d < 0 ? d + length : d;
}
function lane(side) {
  if (side !== -1 && side !== 1) throw RangeError('Expected lane side -1 or 1');
  return side === 1 ? 1 : 0;
}

export class Kernel {
  constructor(options, agents) {
    const [length, offset, gap, acceleration, seconds, entrance, exit, side] = options;
    if (
      options.length !== 8 ||
      !options.every(Number.isFinite) ||
      length <= 0 ||
      offset <= 0 ||
      gap <= 0 ||
      gap > length ||
      acceleration <= 0 ||
      seconds <= 0 ||
      seconds * hz > 0xffffffff ||
      entrance < 0 ||
      entrance >= exit ||
      exit > length ||
      agents.length % 4 !== 0 ||
      !agents.every((x) => Math.abs(x) <= 1e12) ||
      !options.every((x) => Math.abs(x) <= 1e12)
    )
      throw RangeError('Invalid flow options or agents');
    const n = agents.length / 4;
    this.length = length;
    this.offset = offset;
    this.gap = gap;
    this.acceleration = acceleration;
    this.duration = Math.ceil(seconds * hz);
    this.entrance = entrance;
    this.exit = exit;
    this.blocked = lane(side);
    this.s = new Float64Array(n);
    this.p = new Float64Array(n);
    this.lane = new Uint8Array(n);
    this.remaining = new Uint32Array(n);
    this.cruise = new Float64Array(n);
    this.speed = new Float64Array(n);
    this.travel = new Float64Array(n);
    this.braking = new Uint8Array(n);
    this.order = new Int32Array(n);
    this.moves = new Int32Array(n);
    this.ahead = new Int32Array(n * 2);
    this.behind = new Int32Array(n * 2);
    this.tick = this.passes = this.changes = this.waiting = this.violations = 0;
    for (let i = 0; i < n; i++) {
      this.order[i] = i;
      this.s[i] = agents[4 * i];
      this.p[i] = phase(this.s[i], length);
      this.lane[i] = lane(agents[4 * i + 1]);
      this.cruise[i] = agents[4 * i + 2];
      this.speed[i] = agents[4 * i + 3];
      if (this.cruise[i] <= 0 || this.speed[i] < 0) throw RangeError('Invalid speed');
    }
    this.order.sort((a, b) => this.p[a] - this.p[b] || a - b);
    this.neighbors();
    for (let i = 0; i < n; i++) {
      const j = this.ahead[2 * i + this.lane[i]];
      if (j >= 0 && distance(this.p[i], this.p[j], length) + gap * 1e-9 < gap)
        throw RangeError('Initial agents overlap on a lane');
    }
  }

  // Seed each circular sweep with the last occupant of each lane. During
  // lateral travel the source and destination are both occupied.
  neighbors() {
    const { order, lane, remaining, ahead, behind } = this;
    const n = order.length;
    for (let dir = -1; dir <= 1; dir += 2) {
      const index = dir < 0 ? ahead : behind;
      let left = -1,
        right = -1;
      for (let k = dir < 0 ? 0 : n - 1; k >= 0 && k < n; k -= dir) {
        const i = order[k];
        if (left < 0 && (!lane[i] || remaining[i])) left = i;
        if (right < 0 && (lane[i] || remaining[i])) right = i;
        if (left >= 0 && right >= 0) break;
      }
      for (let k = dir < 0 ? n - 1 : 0; k >= 0 && k < n; k += dir) {
        const i = order[k];
        index[2 * i] = left === i ? -1 : left;
        index[2 * i + 1] = right === i ? -1 : right;
        if (!lane[i] || remaining[i]) left = i;
        if (lane[i] || remaining[i]) right = i;
      }
    }
  }

  step(closed = false) {
    const {
      length,
      gap,
      p,
      s,
      lane,
      cruise,
      speed,
      remaining,
      order,
      moves,
      ahead,
      behind,
      travel,
      braking,
      entrance,
      exit,
      blocked,
      acceleration,
      duration,
    } = this;
    const n = order.length,
      horizon = duration / hz + 2,
      dv = acceleration / hz;
    // Batch proposals against a common snapshot, then rebuild reservations.
    let count = 0;
    for (let i = 0; i < n; i++) {
      if (remaining[i]) continue;
      const to = 1 - lane[i];
      const inside = p[i] >= entrance && p[i] < exit;
      const near = distance(p[i], entrance, length) < cruise[i] * horizon + gap * 3;
      if (closed && to === blocked && (inside || near)) continue;
      const forced = closed && !inside && near && lane[i] === blocked;
      const room = forced ? gap : gap * 1.3;
      const next = ahead[2 * i + to],
        rear = behind[2 * i + to];
      if (next >= 0 && distance(p[i], p[next], length) < room) continue;
      if (rear >= 0 && distance(p[rear], p[i], length) < room) continue;
      if (!forced) {
        const lead = ahead[2 * i + lane[i]];
        if (lead < 0 || remaining[lead] || cruise[lead] >= cruise[i]) continue;
        const current = distance(p[i], p[lead], length) - room + cruise[lead] * horizon;
        if (current >= cruise[i] * horizon) continue;
        if (
          next >= 0 &&
          distance(p[i], p[next], length) - room + cruise[next] * horizon <= current + gap
        )
          continue;
      }
      moves[count++] = i;
    }
    if (count) {
      this.changes += count;
      for (let j = 0; j < count; j++) {
        const i = moves[j];
        lane[i] ^= 1;
        remaining[i] = duration;
      }
      this.neighbors();
    }

    const spacing = gap * 1.35;
    for (let i = 0; i < n; i++) {
      let v = Math.min(speed[i] + dv, Math.max(cruise[i], speed[i] - dv));
      for (let l = 0; l < 2; l++) {
        if (lane[i] !== l && !remaining[i]) continue;
        const j = ahead[2 * i + l];
        if (j >= 0 && speed[j] < v) {
          const slack = distance(p[i], p[j], length) - spacing;
          v = Math.min(v, speed[j] + dv + 2 * Math.max(0, slack));
        }
      }
      if (closed && (lane[i] === blocked || remaining[i])) {
        const stop = Math.max(0, (distance(p[i], entrance, length) || length) - gap * 0.5);
        v = Math.min(v, Math.sqrt(2 * acceleration * stop), stop * hz);
      }
      travel[i] = v / hz;
    }

    // A sudden stop can propagate from the beginning to the end of the array.
    for (let pass = 0; pass < 2; pass++) {
      for (let k = n - 1; k >= 0; k--) {
        const i = order[k];
        for (let l = 0; l < 2; l++) {
          if (lane[i] !== l && !remaining[i]) continue;
          const j = ahead[2 * i + l];
          if (j >= 0) {
            const slack = Math.max(0, distance(p[i], p[j], length) - spacing);
            travel[i] = Math.min(travel[i], travel[j] + slack);
          }
        }
      }
    }
    for (let k = 0; k < n; k++) {
      const i = order[k];
      if (remaining[i]) continue;
      for (let step = 1; step < n; step++) {
        const j = order[(k + step) % n];
        const d = distance(p[i], p[j], length);
        if (d > travel[i] || remaining[j] || lane[i] === lane[j]) break;
        if (d > 0 && travel[i] >= d + travel[j]) this.passes++;
      }
    }

    this.tick++;
    this.waiting = 0;
    for (let i = 0; i < n; i++) {
      if (closed && (lane[i] === blocked || remaining[i])) {
        const d = distance(p[i], entrance, length);
        if (d > 0 && travel[i] >= d) this.violations++;
      }
      const v = travel[i] * hz;
      braking[i] = v + 1e-9 < Math.min(speed[i] + dv, cruise[i]) ? 1 : 0;
      this.waiting += braking[i];
      speed[i] = v;
      s[i] += travel[i];
      p[i] = phase(s[i], length);
      if (remaining[i]) remaining[i]--;
    }
    for (let k = 1; k < n; k++) {
      const i = order[k];
      let j = k;
      while (j > 0) {
        const prev = order[j - 1];
        if (p[prev] < p[i] || (p[prev] === p[i] && prev < i)) break;
        order[j--] = prev;
      }
      order[j] = i;
    }
    this.neighbors();
  }

  read(start, span) {
    const { length, p, s, lane, offset, speed, remaining, braking, duration } = this;
    const all = span >= length;
    start = phase(start, length);
    let count = all ? s.length : 0;
    if (!all)
      for (let i = 0; i < s.length; i++) {
        if (distance(start, p[i], length) < span) count++;
      }
    const out = new Float64Array(5 + 6 * count);
    out[0] = this.tick;
    out[1] = this.passes;
    out[2] = this.changes;
    out[3] = this.waiting;
    out[4] = this.violations;
    let k = 5;
    for (let i = 0; i < s.length; i++) {
      if (!all && !(distance(start, p[i], length) < span)) continue;
      const side = lane[i] ? 1 : -1,
        t = remaining[i] / duration;
      out[k++] = i;
      out[k++] = s[i];
      out[k++] = side * offset * (1 - 2 * t * t * (3 - 2 * t));
      out[k++] = speed[i];
      out[k++] = side;
      out[k++] = braking[i];
    }
    return out;
  }
}
