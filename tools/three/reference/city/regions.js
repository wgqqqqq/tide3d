// Pure JS control. One shared routing table and compact FIFO lanes per region.
// A regular InstancedMesh owns the destination buffer. No Wasm or Tide3D code.
export class RegionFlow {
  constructor(road, { agents, regions, offset = 1.35, gap = 4, view }, project, fixed = false) {
    this.project = project;
    this.road = road;
    this.regions = regions;
    this.regionIds = new Map();
    regions.forEach(({ id }, i) => {
      if (id === undefined) return;
      if (typeof id !== 'string' || !id.trim() || this.regionIds.has(id))
        throw RangeError('Invalid region ID');
      this.regionIds.set(id, i);
    });
    this.region = 0;
    // The GPU comparison uses integer motion and the same graph/queues.
    // Leave the default floating-point reference available for Rust runs.
    const unit = fixed ? 60000 : 1;
    this.gap = fixed ? Math.round(gap * unit) : gap;
    this.offset = offset;
    this.closed = -1;
    this.timing = globalThis.initialCity?.trial ? [0, 0] : null;
    this.n = road.nodes.length;
    this.open = road.plan(-1);
    this.width = agents.length;
    this.links = road.links.filter(Boolean);
    if (fixed) {
      this.links = this.links.map((link) => ({ ...link, length: Math.round(link.length * unit) }));
      this.project = (a, spacing, offset) => {
        a.p /= unit;
        project(a, spacing / unit, offset);
      };
    }
    this.lookup = new Int32Array(this.n * this.n).fill(-1);
    this.links.forEach(({ from, to }, id) => {
      this.lookup[from * this.n + to] = id;
    });
    const count = regions.length * agents.length;
    this.count = count;
    this.lane = new Int32Array(count);
    this.prev = new Int32Array(count);
    this.goal = new Int32Array(count);
    this.home = new Int32Array(count);
    this.away = new Int32Array(count);
    this.p = fixed ? new Int32Array(count) : new Float64Array(count);
    this.cruise = new Float64Array(count);
    this.speed = new Float64Array(count);
    this.free = new Float64Array(count);
    this.age = new Uint32Array(count);
    this.trips = new Uint32Array(count);
    this.ahead = new Int32Array(count).fill(-1);
    this.behind = new Int32Array(count).fill(-1);
    this.tail = new Int32Array(regions.length * this.links.length).fill(-1);
    this.busy = new Uint8Array(this.n * regions.length);
    this.priority = new Int32Array(this.n);
    this.ids = new Int32Array(count);
    this.moving = 0;
    this.tick =
      this.waiting =
      this.stranded =
      this.delivered =
      this.rerouted =
      this.occupants =
      this.violations =
        0;
    const initial = agents.map(({ from, to, progress }) => {
      const lane = this.links[this.lookup[from * this.n + to]];
      if (!fixed) return progress ?? lane.length / 2;
      return Math.round(progress === undefined ? lane.length / 2 : progress * unit);
    });
    const order = agents.map((_, id) => id).sort((a, b) => initial[b] - initial[a]);
    for (let r = 0; r < regions.length; r++) {
      for (const j of order) {
        const { from, to, speed, goal = to } = agents[j],
          id = r * this.width + j;
        const lane = this.lookup[from * this.n + to],
          k = r * this.links.length + lane;
        this.lane[id] = this.prev[id] = lane;
        this.goal[id] = this.away[id] = goal;
        this.home[id] = from;
        this.p[id] = initial[j];
        const velocity = speed * (regions[r].speedScale ?? 1);
        this.speed[id] = this.cruise[id] = fixed ? Math.round(velocity * 1000) * 60 : velocity;
        const prior = this.tail[k];
        this.ahead[id] = prior;
        if (prior >= 0) this.behind[prior] = id;
        this.tail[k] = id;
      }
    }
    this.radius =
      Math.max(...road.nodes.map((a) => Math.max(Math.abs(a.x), Math.abs(a.z)))) + 2 * gap;
    this.observe(view);
  }
  target(i, to) {
    const goal = this.goal[i];
    return goal !== to ? goal : goal === this.home[i] ? this.away[i] : this.home[i];
  }
  move(closed, region = 0) {
    const multi = closed instanceof Set;
    const detour = multi || closed >= 0;
    const names = this.names;
    const {
      links,
      lookup,
      n,
      goal,
      home,
      away,
      age,
      lane,
      p,
      ahead,
      behind,
      priority,
      open,
      tail,
      busy,
      free,
      cruise,
      gap,
      width,
    } = this;
    if (closed !== this.closed || region !== this.region) {
      if (detour) {
        if (this.detourEdge !== closed) {
          this.detourEdge = closed;
          this.detour = this.road.plan(closed);
        }
        const before = region === this.region ? (this.next ?? open) : open;
        const first = region * width;
        for (let i = first; i < first + width; i++) {
          const via = links[lane[i]].to,
            k = via * n + this.target(i, via);
          if (before[k] >= 0 && this.detour[k] >= 0 && before[k] !== this.detour[k])
            this.rerouted++;
        }
      }
      this.next = detour ? this.detour : open;
      this.closed = closed;
      this.region = region;
    }
    let moving = 0,
      waiting = 0,
      stranded = 0,
      occupants = 0;
    for (let r = 0; r < this.regions.length; r++) {
      const first = r * width,
        end = first + width,
        b = r * n,
        f = r * links.length;
      const next = r === region && detour ? this.next : open;
      priority.fill(-1);
      for (let i = first; i < end; i++) {
        const a = ahead[i],
          e = links[lane[i]],
          via = e.to;
        const d = (free[i] =
          a < 0 ? cruise[i] / 60 : Math.min(cruise[i] / 60, Math.max(0, p[a] - p[i] - gap)));
        if (p[i] + d <= e.length - gap || busy[b + via]) continue;
        const g = goal[i] !== via ? goal[i] : goal[i] === home[i] ? away[i] : home[i];
        const hop = next[via * n + g];
        if (hop < 0) continue;
        const last = tail[f + lookup[via * n + hop]];
        if (last >= 0 && p[last] < 2 * gap) continue;
        const other = priority[via];
        if (other < 0 || age[i] > age[other] ||
          (names && age[i] === age[other] && names[i] < names[other])) priority[via] = i;
      }
      busy.fill(0, b, b + n);
      for (let i = first; i < end; i++) {
        let link = links[lane[i]],
          d = free[i];
        const via = link.to;
        if (priority[via] === i) {
          const old = lane[i],
            dest = lookup[via * n + next[via * n + this.target(i, via)]];
          this.prev[i] = old;
          const rear = behind[i];
          if (rear < 0) tail[f + old] = -1;
          else ahead[rear] = -1;
          const last = tail[f + dest];
          ahead[i] = last;
          behind[i] = -1;
          if (last >= 0) behind[last] = i;
          tail[f + dest] = i;
          lane[i] = dest;
          p[i] = p[i] + d - link.length;
          if (goal[i] === via) {
            this.delivered++;
            this.trips[i]++;
            goal[i] = goal[i] === home[i] ? away[i] : home[i];
          }
          link = links[dest];
          if (r === region && (multi ? closed.has(link.edge) : link.edge === closed)) this.violations++;
        } else {
          d = Math.min(d, Math.max(0, link.length - gap - p[i]));
          p[i] += d;
        }
        if (p[i] < gap) busy[b + link.from] = 1;
        this.speed[i] = d * 60;
        if (this.speed[i] > 1e-7) moving++;
        if (d + 1e-9 < cruise[i] / 60) {
          age[i]++;
          waiting++;
        } else age[i] = 0;
        if (r === region && (multi ? closed.has(link.edge) : link.edge === closed)) occupants++;
        if (next[link.to * n + this.target(i, link.to)] < 0) stranded++;
      }
    }
    this.tick++;
    this.moving = moving;
    this.waiting = waiting;
    this.stranded = stranded;
    this.occupants = occupants;
  }
  step(closed = -1, view) {
    return this.advance(1, closed, view);
  }
  advance(steps, closed = -1, view) {
    const timing = this.timing;
    const begin = timing ? performance.now() : 0;
    let region = 0;
    if (closed && typeof closed === 'object') {
      region = this.regionIds.get(closed.region);
      if (region === undefined) throw RangeError('Unknown region');
      closed = closed.edge;
    }
    for (let i = 0; i < steps; i++) this.move(closed, region);
    const moved = timing ? performance.now() : 0;
    const stats = this.observe(view);
    if (timing) {
      if (this.tick % 120 === 1) timing.fill(0);
      if ((this.tick - 1) % 120 >= 20) {
        timing[0] += moved - begin;
        timing[1] += performance.now() - moved;
      }
      if (this.tick % 120 === 0)
        stats.jsPhases = { simulate: timing[0] / 100, extract: timing[1] / 100 };
    }
    return stats;
  }
  observe(view) {
    this.view = view;
    const { tick, moving, waiting, stranded, delivered, rerouted, occupants, violations } = this;
    this.stats = {
      tick,
      moving,
      waiting,
      stranded,
      delivered,
      rerouted,
      occupants,
      violations,
      visible: this.count,
      poseBytes: 0,
      summaryBytes: 0,
    };
    if (this.mesh || view) this.write(this.mesh);
    return this.stats;
  }
  bind(mesh) {
    this.mesh = mesh;
    this.write(mesh);
    return this;
  }
  sync(mesh) {
    return this.write(mesh);
  }
  write(mesh) {
    const { links, regions, width, lane, prev, p, offset, gap, radius, view, ids } = this;
    const a = mesh?.instanceMatrix.array;
    let size = 0;
    const point = {};
    for (let r = 0; r < regions.length; r++) {
      const { x, z } = regions[r];
      if (
        view &&
        (x - radius > view.maxX ||
          x + radius < view.minX ||
          z - radius > view.maxZ ||
          z + radius < view.minZ)
      )
        continue;
      for (let i = r * width, end = i + width; i < end; i++) {
        point.link = links[lane[i]];
        point.prev = links[prev[i]];
        point.p = p[i];
        this.project(point, gap, offset);
        const px = point.x + x,
          pz = point.z + z;
        if (view && (px < view.minX || px > view.maxX || pz < view.minZ || pz > view.maxZ))
          continue;
        const k = size * 16;
        ids[size++] = i;
        if (!a) continue;
        // InstancedMesh initializes the buffer to identity.
        a[k] = -point.dz;
        a[k + 2] = point.dx;
        a[k + 5] = 1;
        a[k + 8] = -point.dx;
        a[k + 10] = -point.dz;
        a[k + 12] = px;
        a[k + 14] = pz;
        a[k + 15] = 1;
      }
    }
    if (mesh) {
      if (size > mesh.instanceMatrix.count) throw RangeError('Missing capacity');
      mesh.count = size;
      mesh.instanceMatrix.clearUpdateRanges();
      if (size) mesh.instanceMatrix.addUpdateRange(0, size * 16);
      mesh.instanceMatrix.needsUpdate = size > 0;
    }
    return (this.stats.visible = size);
  }
  dispose() {
    this.mesh = undefined;
  }
}
