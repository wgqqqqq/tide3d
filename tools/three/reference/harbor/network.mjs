// Group A. The r188 control uses the same directed lane buckets as the city
// reference, with named tie breaks, multiple closures and a separate draw view.
// No simulation service, WebAssembly call or Three object drives the traffic.
import { RoadNetwork as Graph, project } from '../city/network.js';
import { RegionFlow } from '../city/regions.js';

export class RoadNetwork extends Graph {
  // Match the SDK's canonical edge packet, even if callers reorder a list.
  closure(edges) {
    if (edges === -1) return edges;
    if (!Array.isArray(edges)) edges = [edges];
    if (edges.length === 0) return -1;
    if (edges.length === this.last?.length && edges.every((v, i) => this.last[i] === v))
      return this.cut;
    if (edges.some((v) => !Number.isInteger(v) || v < 0 || v >= this.edges.length))
      throw RangeError('Invalid closed edge');
    if (edges.length === 1) return edges[0];
    const set = new Set(edges);
    if (set.size === 1) return edges[0];
    this.last = edges.slice();
    if (set.size !== this.cut?.size || edges.some((v) => !this.cut.has(v)))
      this.cut = new Set([...set].sort((a, b) => a - b));
    return this.cut;
  }
  path(from, to, closed = -1) {
    return super.path(from, to, this.closure(closed));
  }
}

const bytes = new DataView(new ArrayBuffer(8));
// Rust stores the exact f64 bit patterns as decimal integers. Do not round
// those integers to JS doubles when exchanging the two checkpoint formats.
function bits(number) {
  bytes.setFloat64(0, number);
  return JSON.rawJSON(String(bytes.getBigUint64(0)));
}
function parse(text) {
  const data = JSON.parse(text, (_, v, context) => {
    if (typeof v !== 'number' || Number.isSafeInteger(v)) return v;
    return BigInt(context.source);
  });
  const value = (bits) => {
    const n = BigInt(bits);
    if (n < 0n || n >= 1n << 64n) throw Error('Invalid f64 bits');
    bytes.setBigUint64(0, n);
    const v = bytes.getFloat64(0);
    if (!Number.isFinite(v)) throw Error('Invalid motion');
    return v;
  };
  data.graph.nodes = data.graph.nodes.map((p) => p.map(value));
  for (const k of ['gap', 'offset']) data.graph[k] = value(data.graph[k]);
  for (const a of data.agents) {
    a.progress = value(a.progress);
    a.speed = value(a.speed);
    a.start.progress = value(a.start.progress);
    a.start.distance = value(a.start.distance);
  }
  return data;
}

export class NetworkFlow extends RegionFlow {
  constructor(road, options, saved) {
    super(road, { ...options, regions: [{ x: 0, z: 0 }] }, project);
    this.names = options.agents.map((a) => a.id);
    this.slots = new Map(this.names.map((name, i) => [name, i]));
    if (this.slots.size !== this.count || this.names.some((s) => typeof s !== 'string' || !s))
      throw Error('Expected distinct names');
    this.start = options.agents;
    this.wire = this.links.map((l) => l.edge * 2 + Number(road.edges[l.edge][0] !== l.from));
    this.order = this.names
      .map((_, i) => i)
      .sort((a, b) => (this.names[a] < this.names[b] ? -1 : 1));
    this.draws = [];
    if (saved !== undefined) this.restore(saved);
    this.observe(options.view);
  }
  restore(saved) {
    const s = parse(saved);
    const local = parse(this.snapshot());
    if (
      s.version !== 1 ||
      !Number.isSafeInteger(s.tick) ||
      s.tick < 0 ||
      s.agents.length !== this.count ||
      JSON.stringify(s.graph) !== JSON.stringify(local.graph)
    )
      throw Error('Wrong graph');
    this.tick = s.tick;
    this.rerouted = s.rerouted;
    this.closed = this.road.closure(s.closed ?? -1);
    this.next = this.closed === -1 ? this.open : this.road.plan(this.closed);
    const lanes = [];
    for (const [index, id] of this.wire.entries()) lanes[id] = index;
    this.tail.fill(-1);
    this.behind.fill(-1);
    for (const [k, motion] of s.agents.entries()) {
      const i = this.order[k];
      if (
        motion.key !== this.names[i] ||
        JSON.stringify(motion.start) !== JSON.stringify(local.agents[k].start)
      )
        throw Error('Wrong agent');
      const link = lanes[motion.lane];
      const segment = this.links[link];
      if (
        !segment ||
        !this.links[lanes[motion.previous]] ||
        motion.progress < -this.gap ||
        motion.progress > segment.length ||
        motion.speed < 0 ||
        ![motion.age, motion.trips].every((v) => Number.isSafeInteger(v) && v >= 0 && v <= s.tick)
      )
        throw Error('Invalid motion');
      this.lane[i] = link;
      this.prev[i] = lanes[motion.previous];
      this.p[i] = motion.progress;
      this.speed[i] = motion.speed;
      this.age[i] = motion.age;
      this.trips[i] = motion.trips;
      this.goal[i] = motion.trips % 2 ? this.home[i] : this.away[i];
      this.delivered += motion.trips;
      this.waiting += Number(motion.age > 0);
      this.moving += Number(motion.speed > 1e-7);
      const { from, to, edge } = this.links[link];
      if (motion.progress < this.gap) this.busy[from] = 1;
      this.occupants += Number(
        this.closed instanceof Set ? this.closed.has(edge) : this.closed === edge,
      );
      this.stranded += Number(this.next[to * this.n + this.target(i, to)] < 0);
    }
    // Only initial placement or loading needs a sort. New vehicles always
    // join at the tail. The two adjacent links are patched in constant time.
    for (const i of this.order.toSorted((a, b) => this.p[b] - this.p[a])) {
      const lane = this.lane[i];
      const front = this.tail[lane];
      this.ahead[i] = front;
      if (front >= 0) this.behind[front] = i;
      this.tail[lane] = i;
    }
  }
  snapshot() {
    const { nodes, edges } = this.road;
    return JSON.stringify({
      version: 1,
      graph: {
        nodes: nodes.map((p) => [bits(p.x), bits(p.z)]),
        edges,
        gap: bits(this.gap),
        offset: bits(this.offset),
      },
      tick: this.tick,
      closed:
        this.closed === -1 ? null : this.closed instanceof Set ? [...this.closed] : this.closed,
      rerouted: this.rerouted,
      agents: this.order.map((i) => {
        const a = this.start[i];
        return {
          key: this.names[i],
          start: {
            lane: this.wire[this.lookup[a.from * this.n + a.to]],
            away: a.goal,
            progress: bits(a.progress),
            distance: bits(a.speed / 60),
          },
          lane: this.wire[this.lane[i]],
          previous: this.wire[this.prev[i]],
          progress: bits(this.p[i]),
          speed: bits(this.speed[i]),
          age: this.age[i],
          trips: this.trips[i],
        };
      }),
    });
  }
  position(i, point) {
    point.link = this.links[this.lane[i]];
    point.prev = this.links[this.prev[i]];
    point.p = this.p[i];
    project(point, this.gap, this.offset);
    return point;
  }
  get(key) {
    const id = this.slots.get(key);
    if (id === undefined) return undefined;
    const { x, z, dx, dz, p, link } = this.position(id, {});
    return {
      id,
      key,
      x,
      z,
      yaw: Math.atan2(-dx || 0, -dz || 0),
      speed: this.speed[id],
      from: link.from,
      to: link.to,
      goal: this.goal[id],
      progress: p,
      trips: this.trips[id],
    };
  }
  idAt(i) {
    if (!Number.isInteger(i) || i < 0 || i >= this.stats.visible)
      throw RangeError('Invalid visible slot');
    return this.ids[i];
  }
  get agents() {
    return Array.from(this.ids.subarray(0, this.stats.visible), (i) => this.get(this.names[i]));
  }
  observe(view) {
    const stats = super.observe(view);
    // Moving back to an unbounded observation must also refresh the ID array.
    if (!this.mesh && !view) this.write();
    return stats;
  }
  step(closed = -1, view, drawView = view) {
    this.move(this.road.closure(closed));
    const stats = this.observe(drawView);
    this.shareTransforms();
    return stats;
  }
  bind(first, ...rest) {
    this.draws = rest;
    for (const mesh of [first, ...rest]) mesh.frustumCulled = false;
    super.bind(first);
    this.shareTransforms();
    return this;
  }
  shareTransforms() {
    if (!this.draws.length) return;
    const a = this.mesh.instanceMatrix.array.subarray(0, this.stats.visible * 16);
    for (const mesh of this.draws) {
      mesh.count = this.stats.visible;
      mesh.instanceMatrix.array.set(a);
      mesh.instanceMatrix.clearUpdateRanges();
      if (a.length) mesh.instanceMatrix.addUpdateRange(0, a.length);
      mesh.instanceMatrix.needsUpdate = a.length > 0;
    }
  }
  dispose() {
    this.draws = [];
    super.dispose();
  }
}

const byId = (a, b) => (a.id < b.id ? -1 : a.id === b.id ? 0 : 1);
export class Delivery {
  constructor(plan, saved) {
    this.sites = plan.sites.toSorted(byId);
    this.orders = plan.orders.toSorted(byId);
    // Checkpoint identity includes the serialized plan. serde_json retains
    // a fractional digit on integral f64 coordinates and radii.
    this.plan = JSON.stringify({ sites: this.sites, orders: this.orders }, (key, value) =>
      (key === 'x' || key === 'z' || key === 'radius') && Number.isSafeInteger(value)
        ? JSON.rawJSON(value + '.0')
        : value,
    );
    this.dest = new Map(this.sites.map((s, i) => [s.id, i]));
    this.ids = new Map(this.orders.map((o, i) => [o.id, i]));
    this.balances = this.sites.map((s) => s.stock);
    this.tick = 0;
    this.staged = this.orders.map(() => ({}));
    if (
      !this.orders.length ||
      new Set(this.orders.map((o) => o.carrier)).size !== this.orders.length ||
      this.ids.size !== this.orders.length ||
      this.dest.size !== this.sites.length
    )
      throw Error('Duplicate or empty manifest');
    this.records = this.orders.map((o) => {
      const i = this.dest.get(o.from);
      if (
        i === undefined ||
        !this.dest.has(o.to) ||
        o.to === o.from ||
        !Number.isSafeInteger(o.quantity) ||
        o.quantity < 1
      )
        throw Error('Invalid order');
      if ((this.balances[i] -= o.quantity) < 0) throw Error('Stock overdrawn');
      return { order: o.id, site: this.dest.get(o.to), tick: 0, x: 0, z: 0, arrived: false };
    });
    if (saved !== undefined) {
      const s = JSON.parse(saved);
      if (s.version !== 1 || s.plan !== this.plan || s.records.length !== this.orders.length)
        throw Error('Wrong manifest');
      for (const [i, r] of s.records.entries()) {
        if (r.sample) {
          const [tick, x, z] = r.sample.map(Number);
          if (!Number.isSafeInteger(tick) || tick < 1 || !Number.isFinite(x) || !Number.isFinite(z))
            throw Error('Invalid sample');
          this.record(i, tick, x, z);
        }
        if (r.order !== this.records[i].order || r.arrived !== this.records[i].arrived)
          throw Error('Wrong receipt');
      }
      if (s.stock.length !== this.balances.length || s.stock.some((v, i) => v !== this.balances[i]))
        throw Error('Wrong stock');
    }
  }
  record(i, tick, x, z) {
    this.tick = Math.max(this.tick, tick);
    const r = this.records[i],
      s = this.sites[r.site];
    r.tick = tick;
    r.x = x;
    r.z = z;
    const dx = x - s.x,
      dz = z - s.z;
    if (dx * dx + dz * dz > s.radius * s.radius) return false;
    r.arrived = true;
    this.balances[r.site] += this.orders[i].quantity;
    return true;
  }
  observeNetwork(flow) {
    const tick = flow.tick;
    if (!Number.isSafeInteger(tick) || tick < 1 || tick < this.tick) throw Error('Stale tick');
    if (flow !== this.source) {
      const slots = this.orders.map((o) => flow.slots.get(o.carrier));
      if (slots.some((id, i) => id === undefined && !this.records[i].arrived))
        throw Error('Missing delivery carrier');
      this.slots = slots;
      this.source = flow;
    }
    // Validate the batch before crediting any of the orders, as in Rust.
    for (let i = 0; i < this.records.length; i++) {
      const r = this.records[i];
      if (r.arrived) continue;
      const { x, z } = flow.position(this.slots[i], this.staged[i]);
      if (
        !Number.isFinite(x) ||
        !Number.isFinite(z) ||
        (r.tick === tick && (r.x !== x || r.z !== z))
      )
        throw Error('Conflicting sample');
    }
    let signed = 0;
    for (let i = 0; i < this.records.length; i++) {
      if (this.records[i].arrived || this.records[i].tick === tick) continue;
      const { x, z } = this.staged[i];
      if (this.record(i, tick, x, z)) signed++;
    }
    return signed;
  }
  stock(site) {
    return this.balances[this.dest.get(site)];
  }
  arrival(order) {
    const r = this.records[this.ids.get(order)];
    return r.arrived ? r.tick : undefined;
  }
  assertAt(tick) {
    if (this.records.some((r) => r.tick > tick || (!r.arrived && r.tick !== tick)))
      throw Error('Stale order');
  }
  snapshot() {
    return JSON.stringify({
      version: 1,
      plan: this.plan,
      stock: this.balances,
      records: this.records.map((r) => ({
        order: r.order,
        sample: r.tick ? [r.tick, String(r.x), String(r.z)] : null,
        arrived: r.arrived,
      })),
    });
  }
  dispose() {
    this.source = undefined;
  }
}
