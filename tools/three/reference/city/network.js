// Browser control for the upstream three.js entry. The graph, route solver,
// lane decisions, turns and transforms run entirely in JS.
import { RegionFlow } from './regions.js';
export class RoadNetwork {
  static grid(columns, rows, spacing = 20) {
    if (
      !Number.isInteger(columns) ||
      !Number.isInteger(rows) ||
      columns < 1 ||
      rows < 1 ||
      columns * rows > 512 ||
      !Number.isFinite(spacing) ||
      spacing <= 0
    )
      throw RangeError('Invalid road grid');
    const nodes = [],
      edges = [];
    for (let z = 0; z < rows; z++)
      for (let x = 0; x < columns; x++) {
        const i = nodes.length;
        nodes.push({ x: (x - (columns - 1) / 2) * spacing, z: (z - (rows - 1) / 2) * spacing });
        if (x + 1 < columns) edges.push([i, i + 1]);
        if (z + 1 < rows) edges.push([i, i + columns]);
      }
    return new RoadNetwork({ nodes, edges });
  }
  constructor({ nodes, edges }) {
    this.nodes = nodes;
    this.edges = edges;
    this.links = new Array(nodes.length ** 2);
    const outgoing = nodes.map(() => []);
    let commonLength;
    edges.forEach(([a, b], edge) => {
      for (const [from, to] of [
        [a, b],
        [b, a],
      ]) {
        const p = nodes[from],
          q = nodes[to],
          dx = q.x - p.x,
          dz = q.z - p.z;
        const length = Math.sqrt(dx * dx + dz * dz);
        commonLength ??= length;
        if (length !== commonLength) commonLength = NaN;
        const link = {
          from,
          to,
          x: p.x,
          z: p.z,
          u: dx / length,
          v: dz / length,
          length,
          edge,
        };
        this.links[from * nodes.length + to] = link;
        outgoing[from].push(link);
      }
    });
    if (Number.isInteger(commonLength)) this.outgoing = outgoing;
  }
  // For equal integer lengths, shortest distance is minimum hop count.
  // Each breadth-first layer finalizes the entire preceding layer. Among
  // ties, prefer the route omitting the largest differing vertex, matching
  // the ascending pivots of the weighted solver. Store ranks low word first.
  hopPlan(closed) {
    const n = this.nodes.length,
      words = Math.ceil(n / 32);
    const next = new Int32Array(n * n).fill(-1);
    const depth = new Int32Array(n),
      queue = new Int32Array(n),
      parent = new Int32Array(n);
    const rank = new Uint32Array(n * words);
    for (let source = 0; source < n; source++) {
      depth.fill(-1);
      depth[source] = 0;
      const row = source * n;
      next[row + source] = source;
      queue[0] = source;
      let end = 1;
      for (let head = 0; head < end; head++) {
        const a = queue[head],
          base = a * words;
        if (a === source) rank.fill(0, base, base + words);
        else {
          const p = parent[a],
            start = p * words;
          next[row + a] = p === source ? a : next[row + p];
          for (let i = 0; i < words; i++) rank[base + i] = rank[start + i];
          rank[base + (a >>> 5)] |= 1 << (a & 31);
        }
        const d = depth[a] + 1,
          edges = this.outgoing[a];
        for (let j = 0; j < edges.length; j++) {
          const edge = edges[j];
          if (closed instanceof Set ? closed.has(edge.edge) : edge.edge === closed) continue;
          const b = edge.to;
          if (depth[b] === -1) {
            depth[b] = d;
            parent[b] = a;
            queue[end++] = b;
          } else if (depth[b] === d) {
            const old = parent[b] * words;
            for (let i = words - 1; i >= 0; i--) {
              if (rank[base + i] === rank[old + i]) continue;
              if (rank[base + i] < rank[old + i]) parent[b] = a;
              break;
            }
          }
        }
      }
    }
    return next;
  }
  // Equal-cost alternatives keep the route through the earlier pivot.
  plan(closed) {
    if (this.outgoing) return this.hopPlan(closed);
    const n = this.nodes.length;
    const cost = new Float64Array(n * n).fill(Infinity);
    const next = new Int32Array(n * n).fill(-1);
    for (let i = 0; i < n; i++) {
      cost[i * n + i] = 0;
      next[i * n + i] = i;
    }
    this.links.forEach((link, i) => {
      if (closed instanceof Set ? !closed.has(link.edge) : link.edge !== closed) {
        cost[i] = link.length;
        next[i] = link.to;
      }
    });
    for (let k = 0; k < n; k++)
      for (let i = 0; i < n; i++) {
        const a = i * n,
          b = k * n,
          start = cost[a + k];
        if (start === Infinity) continue;
        for (let j = 0; j < n; j++) {
          const score = start + cost[b + j];
          if (score < cost[a + j]) {
            next[a + j] = next[a + k];
            cost[a + j] = score;
          }
        }
      }
    return next;
  }
  path(from, to, closed = -1) {
    if (closed === -1) this.openPreview ??= this.plan(-1);
    else if (this.previewEdge !== closed) {
      this.detourPreview = this.plan(closed);
      this.previewEdge = closed;
    }
    const next = closed === -1 ? this.openPreview : this.detourPreview,
      path = [from];
    while (from !== to) {
      from = next[from * this.nodes.length + to];
      if (!(from >= 0) || path.length >= this.nodes.length) return [];
      path.push(from);
    }
    return path;
  }
  dispose() {
    this.openPreview = this.detourPreview = this.previewEdge = undefined;
  }
}

// Independent JS control for the optional fixed-point GPU lane solver.
// Matrices are written to regular three.js buffers, including turns.
export class GpuNetworkFlow extends RegionFlow {
  constructor(road, options) {
    super(road, { regions: [{ x: 0, z: 0 }], ...options }, project, true);
  }
  inspect() {
    return { ...this.stats, observedTick: this.tick };
  }
  async inspectAsync() {
    return this.inspect();
  }
}

export class NetworkFlow {
  constructor(road, options) {
    if (options.regions) return new RegionFlow(road, options, project);
    const { agents, offset = 1.35, gap = 4, view } = options;
    this.road = road;
    this.n = road.nodes.length;
    this.offset = offset;
    this.gap = gap;
    this.closed = -1;
    this.next = this.open = road.plan(-1);
    this.tick = this.delivered = this.rerouted = this.violations = 0;
    this.owner = new Int32Array(this.n);
    this.lanes = road.links.map(() => []);
    this.active = new Set();
    this.fleet = agents.map(({ from, to, speed, progress, goal = to }, id) => {
      const key = from * this.n + to;
      const link = road.links[key];
      return {
        id,
        key,
        link,
        prev: link,
        p: progress ?? link.length / 2,
        home: from,
        away: goal,
        goal,
        cruise: speed,
        speed,
        age: 0,
        trips: 0,
      };
    });
    for (const a of this.fleet) {
      const lane = this.lanes[a.key];
      lane.push(a);
      this.active.add(lane);
    }
    for (const lane of this.active) lane.sort((a, b) => b.p - a.p);
    this.visible = [];
    this.matrices = new Float32Array(0);
    this.observe(view);
  }

  step(closed = -1, view) {
    this.move(closed);
    return this.observe(view);
  }
  advance(count, closed = -1, view) {
    if (!Number.isInteger(count) || count < 1 || count > 120)
      throw RangeError('Expected 1–120 network steps');
    for (let i = 0; i < count; i++) this.move(closed);
    return this.observe(view);
  }
  move(closed) {
    const { road, fleet, owner, lanes, active, gap, n } = this;
    if (closed !== this.closed) {
      if (closed < 0) this.next = this.open;
      else {
        if (this.detourEdge !== closed) {
          this.detourEdge = closed;
          this.detour = road.plan(closed);
        }
        for (const a of fleet) {
          const k = a.link.to * n + target(a);
          if (this.next[k] >= 0 && this.detour[k] >= 0 && this.next[k] !== this.detour[k])
            this.rerouted++;
        }
        this.next = this.detour;
      }
      this.closed = closed;
    }
    owner.fill(-1);
    // Single-file FIFO lanes. Only leading vehicles can leave, so a single
    // initial sort is sufficient. A turning vehicle holds its intersection.
    for (const lane of active) {
      let front = Infinity;
      for (const a of lane) {
        a.d = Math.min(a.cruise / 60, Math.max(0, front - a.p - gap));
        front = a.p;
        if (a.p < gap) owner[a.link.from] = -2;
      }
    }
    // Oldest blocked agent wins ties, then stable ID.
    for (const a of fleet) {
      const via = a.link.to;
      if (a.p + a.d <= a.link.length - gap || owner[via] === -2) continue;
      const hop = this.next[via * n + target(a)];
      if (hop < 0) continue;
      const exit = lanes[via * n + hop];
      if (exit.length && exit[exit.length - 1].p < 2 * gap) continue;
      const previous = owner[via];
      if (previous < 0 || a.age > fleet[previous].age) owner[via] = a.id;
    }
    for (const a of fleet) {
      const via = a.link.to;
      if (owner[via] === a.id) {
        a.p = a.p + a.d - a.link.length;
        a.prev = a.link;
        const lane = lanes[a.key];
        lane.shift();
        if (!lane.length) active.delete(lane);
        a.key = via * n + this.next[via * n + target(a)];
        lanes[a.key].push(a);
        active.add(lanes[a.key]);
        if (via === a.goal) {
          a.trips++;
          this.delivered++;
          a.goal = target(a);
        }
        a.link = road.links[a.key];
        if (a.link.edge === closed) this.violations++;
      } else {
        a.d = Math.min(a.d, Math.max(0, a.link.length - gap - a.p));
        a.p += a.d;
      }
      a.age = a.d + 1e-9 < a.cruise / 60 ? a.age + 1 : 0;
      a.speed = a.d * 60;
    }
    this.tick++;
  }

  observe(view) {
    const { n, next, closed, tick, delivered, rerouted, violations } = this;
    const agents = this.visible;
    agents.length = 0;
    let waiting = 0,
      stranded = 0,
      occupants = 0;
    for (const a of this.fleet) {
      if (a.age > 0) waiting++;
      if (a.link.edge === closed) occupants++;
      if (next[a.link.to * n + target(a)] < 0) stranded++;
      project(a, this.gap, this.offset);
      const { x, z } = a;
      if (view && (x < view.minX || x > view.maxX || z < view.minZ || z > view.maxZ)) continue;
      agents.push(a);
    }
    this.snapshot = this.matrixCache = undefined;
    this.stats = {
      tick,
      delivered,
      waiting,
      stranded,
      rerouted,
      occupants,
      violations,
      visible: agents.length,
    };
    return this.stats;
  }
  idAt(index) {
    if (!Number.isInteger(index) || index < 0 || index >= this.visible.length)
      throw RangeError('Invalid visible slot');
    return this.visible[index].id;
  }
  get agents() {
    return (this.snapshot ??= this.visible.map(
      ({ id, x, z, dx, dz, speed, goal, p: progress, trips, link: { from, to } }) => ({
        id,
        x,
        z,
        yaw: Math.atan2(-dx || 0, -dz || 0),
        speed,
        from,
        to,
        goal,
        progress,
        trips,
      }),
    ));
  }
  sync(...meshes) {
    const n = this.visible.length;
    if (
      !meshes.length ||
      meshes.some((mesh) => !mesh?.isInstancedMesh || mesh.instanceMatrix.count < n)
    )
      throw RangeError('InstancedMesh too small');
    if (!this.matrixCache) {
      const size = n * 16;
      if (this.matrices.length < size)
        this.matrices = new Float32Array(Math.max(size, 2 * this.matrices.length));
      const a = this.matrices;
      // Invariant elements (zeroes) stay unchanged in the private buffer.
      for (let i = 0, k = 0; i < n; i++, k += 16) {
        const { x, z, dx, dz } = this.visible[i];
        a[k] = -dz;
        a[k + 2] = dx;
        a[k + 5] = 1;
        a[k + 8] = -dx;
        a[k + 10] = -dz;
        a[k + 12] = x;
        a[k + 14] = z;
        a[k + 15] = 1;
      }
      this.matrixCache = a.length === size ? a : a.subarray(0, size);
    }
    for (const mesh of meshes) {
      mesh.count = n;
      mesh.instanceMatrix.array.set(this.matrixCache);
      mesh.instanceMatrix.needsUpdate = true;
      mesh.boundingBox = mesh.boundingSphere = null;
    }
    return n;
  }
  dispose() {
    this.fleet =
      this.active =
      this.lanes =
      this.visible =
      this.snapshot =
      this.matrices =
      this.matrixCache =
        null;
  }
}

function target(a) {
  if (a.link.to !== a.goal) return a.goal;
  return a.goal === a.home ? a.away : a.home;
}

export function project(agent, gap, offset) {
  const { link, prev, p } = agent;
  const { u, v } = link;
  const bx = link.x - v * offset,
    bz = link.z + u * offset;
  if (p >= gap) {
    agent.x = bx + u * p;
    agent.z = bz + v * p;
    agent.dx = u;
    agent.dz = v;
    return;
  }
  // Cubic with controls on the two offset lane centres.
  const t = (p + gap) / (2 * gap),
    s = 1 - t;
  const ax = link.x - prev.v * offset,
    az = link.z + prev.u * offset;
  const x0 = ax - prev.u * gap,
    z0 = az - prev.v * gap,
    x3 = bx + u * gap,
    z3 = bz + v * gap;
  const x = s * s * s * x0 + 3 * s * s * t * ax + 3 * s * t * t * bx + t * t * t * x3;
  const z = s * s * s * z0 + 3 * s * s * t * az + 3 * s * t * t * bz + t * t * t * z3;
  const dx = 3 * s * s * (ax - x0) + 6 * s * t * (bx - ax) + 3 * t * t * (x3 - bx);
  const dz = 3 * s * s * (az - z0) + 6 * s * t * (bz - az) + 3 * t * t * (z3 - bz);
  const len = Math.sqrt(dx * dx + dz * dz);
  agent.x = x;
  agent.z = z;
  agent.dx = len < 1e-9 ? u : dx / len;
  agent.dz = len < 1e-9 ? v : dz / len;
}
