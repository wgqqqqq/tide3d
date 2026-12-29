// Independent three.js control. Keep the circular traffic queue in typed arrays;
// one ordered sweep handles all leader constraints without a spatial search.
const capacity = 24,
  lap = 121310,
  turn = 4555,
  straight = 56100;
const branch = 1 << 20,
  fork = 15000,
  merge = 33000;
const radix = 4294967296;

export class Traffic {
  constructor({ count, origin = [0, 0, 0], scale = 1, pairsPerRow = 16 }, saved) {
    if (
      !Number.isInteger(count) ||
      count < 0 ||
      count > 65536 ||
      !Number.isInteger(pairsPerRow) ||
      pairsPerRow < 1 ||
      pairsPerRow > 1024 ||
      !(scale >= 0.001 && scale <= 1000) ||
      origin.length !== 3 ||
      !origin.every((n) => Math.abs(n) <= 1e7)
    )
      throw RangeError('Invalid traffic count or layout');
    this.position = new Uint32Array(count);
    this.matrices = new Float32Array(16 * count);
    this.scale = scale;
    this.origin = origin;
    this.columns = pairsPerRow;
    if (saved !== undefined) {
      if (
        !Array.isArray(saved) ||
        saved.length !== count + 12 ||
        saved[0] !== 1 ||
        saved[1] !== count ||
        saved.some((n) => !Number.isInteger(n) || n < 0 || n >= radix)
      )
        throw Error('Invalid traffic snapshot');
      this.position.set(saved.slice(12));
    }
    let checksum = 0;
    for (let base = 0; base < count; base += capacity) {
      const slots = Math.min(capacity, count - base);
      const offset = ((base / capacity) * 1877 + 12000) % lap;
      let length = 0;
      for (let i = 0; i < slots; i++) {
        if (!saved) this.position[base + i] = (offset + Math.floor((i * lap) / slots)) % lap;
        const v = this.position[base + i];
        if (saved) {
          const p = v & ~branch,
            q = this.position[base + ((i + 1) % slots)] & ~branch;
          const gap = q > p ? q - p : lap - p + q;
          if (p < 0 || p >= lap || (p !== v && (p < fork || p >= merge)) || gap < 3800 || gap > lap)
            throw Error('Invalid traffic snapshot');
          length += gap;
        }
        checksum = (checksum * 31 + v) >>> 0;
      }
      if (saved && length !== lap) throw Error('Invalid traffic snapshot');
    }
    if (saved && checksum !== saved[11]) throw Error('Invalid traffic snapshot');
    const big = (i) => (saved ? saved[i] + saved[i + 1] * radix : 0);
    this.stats = {
      tick: big(2),
      active: count,
      moving: saved?.[9] ?? 0,
      deliveries: big(4),
      delivered: saved?.[8] ?? 0,
      detours: big(6),
      yielding: saved?.[10] ?? 0,
      checksum,
    };
    this.place();
  }
  step(closed = false) {
    if (!this.position) throw Error('Traffic disposed');
    const positions = this.position;
    let delivered = 0,
      moving = 0,
      yielding = 0,
      detours = this.stats.detours,
      checksum = 0;
    for (let base = 0; base < positions.length; base += capacity) {
      const end = Math.min(base + capacity, positions.length);
      const first = positions[base] & ~branch;
      for (let i = base; i < end; i++) {
        const p = positions[i] & ~branch;
        let bypass = positions[i] & branch;
        const next = i + 1 === end ? first : positions[i + 1] & ~branch;
        const safe = (next > p ? next - p : lap - p + next) - 3800;
        const cruise = 100 + ((17 * i + 5) % 46);
        const target = bypass ? Math.floor((2 * cruise) / 3) : cruise;
        const speed = Math.min(safe, target);
        if (speed < target) yielding++;
        if (speed) moving++;
        let q = p + speed;
        if (closed && p < fork && q >= fork) {
          bypass = branch;
          detours++;
        }
        if (q >= merge) bypass = 0;
        if (p < straight && q >= straight) delivered++;
        if (q >= lap) q -= lap;
        positions[i] = q | bypass;
        checksum = (checksum * 31 + positions[i]) >>> 0;
      }
    }
    this.stats = {
      tick: this.stats.tick + 1,
      active: positions.length,
      moving,
      deliveries: this.stats.deliveries + delivered,
      delivered,
      detours,
      yielding,
      checksum,
    };
    this.place();
    return this.stats;
  }
  place() {
    const m = this.matrices,
      scale = this.scale,
      origin = this.origin;
    for (let base = 0; base < this.position.length; base += capacity) {
      const lane = base / capacity,
        sign = lane % 2 ? -1 : 1,
        pair = Math.floor(lane / 2);
      const center = 4.3 + (pair ? ((pair - 1) % this.columns) * 8.6 : 0);
      const depth = pair ? 90 + Math.floor((pair - 1) / this.columns) * 70 : 0;
      const end = Math.min(base + capacity, this.position.length);
      for (let i = base; i < end; i++) {
        const pos = this.position[i];
        let p = pos & ~branch;
        const back = p >= lap / 2;
        if (back) p -= lap / 2;
        let dx = 0,
          dz = 1,
          x = -1.45,
          t = 16.45 + p * 0.001;
        if (p >= straight) {
          const angle = ((p - straight) * Math.PI) / turn;
          dx = Math.sin(angle);
          dz = Math.cos(angle);
          x = -1.45 * dz;
          t = 72.55 + 1.45 * dx;
        } else if (pos & branch) {
          const u = Math.min(1, Math.min(p - fork, merge - p) / 5000);
          x += 1.2 * u * u * (3 - 2 * u);
          const slope = (p - fork < merge - p ? 1.44 : -1.44) * u * (1 - u);
          dz = 1 / Math.sqrt(1 + slope * slope);
          dx = slope * dz;
        }
        if (back) {
          x = -x;
          t = 89 - t;
          dx = -dx;
          dz = -dz;
        }
        const j = i * 16;
        m[j] = m[j + 10] = dz * scale;
        m[j + 2] = dx * sign * scale;
        m[j + 8] = -m[j + 2];
        m[j + 5] = scale;
        m[j + 12] = origin[0] + scale * sign * (center + x);
        m[j + 13] = origin[1];
        m[j + 14] = origin[2] - scale * (depth + t);
        m[j + 15] = 1;
      }
    }
  }
  snapshot() {
    if (!this.position) throw Error('Traffic disposed');
    const s = this.stats;
    const split = (n) => [n >>> 0, Math.floor(n / radix)];
    return [
      1,
      s.active,
      ...split(s.tick),
      ...split(s.deliveries),
      ...split(s.detours),
      s.delivered,
      s.moving,
      s.yielding,
      s.checksum,
      ...this.position,
    ];
  }
  dispose() {
    this.position = null;
  }
}
