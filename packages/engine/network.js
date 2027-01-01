// One Rust simulation per flow. An observation contains global counters plus
// the selected positions. Neither editing the view nor reading it advances time.
import { networkSource } from './lifecycle.js';
import { indexRegions, closureTarget } from './network-regions.js';
import {
  instanceSource,
  bindInstances,
  updateInstances,
  unbindInstances,
} from './instance-binding.js';
const maxNodes = 8192,
  maxEdges = 131072,
  denseLimit = 512,
  header = 7,
  stride = 11;
const validNode = (id, n) => Number.isInteger(id) && id >= 0 && id < n;
function checkEdge(id, n) {
  if (id !== -1 && !validNode(id, n)) throw RangeError('Invalid closed edge');
}
// Each native graph keeps one staged multi-edge packet. Reuse it across
// views and ticks, even if the caller reconstructs or reorders the list.
const staged = -2;
class Closures {
  #packet;
  #last;
  encode(world, edges, count) {
    if (!Array.isArray(edges)) {
      checkEdge(edges, count);
      return edges;
    }
    if (edges.length === 0) return -1;
    const previous = this.#last;
    let same = previous?.length === edges.length;
    for (let i = 0; i < edges.length; i++) {
      if (!validNode(edges[i], count)) throw RangeError('Invalid closed edge');
      if (same && previous[i] !== edges[i]) same = false;
    }
    if (edges.length === 1) return edges[0];
    if (same) return staged;
    const packet = Uint32Array.from(new Set(edges)).sort();
    if (packet.length === 1) return packet[0];
    if (
      this.#packet?.length !== packet.length ||
      packet.some((edge, i) => this.#packet[i] !== edge)
    ) {
      if (!world.stageClosures)
        throw Error('TIDE_MISSING_NETWORK_CLOSURES: rebuild the Tide3D host');
      world.stageClosures(packet);
      this.#packet = packet;
    }
    this.#last = edges.slice();
    return staged;
  }
  key(code) {
    return code === staged ? this.#packet : code;
  }
}

function create(road, { offset = 1.35, gap = 4, agents, regions, parallel = true }) {
  if (!(road instanceof RoadNetwork)) throw TypeError('Expected RoadNetwork');
  if (!Array.isArray(agents) || !Number.isFinite(offset) || !Number.isFinite(gap))
    throw TypeError('Expected agents and finite spacing');
  if (
    regions !== undefined &&
    (!Array.isArray(regions) ||
      regions.length === 0 ||
      regions.length > 100000 ||
      regions.length * agents.length > 100000 ||
      typeof parallel !== 'boolean')
  )
    throw RangeError('Expected independent regions with up to 100000 agents total');
  const initial = new Float64Array(agents.length * 5);
  for (let i = 0; i < agents.length; i++) {
    const { from, to, speed, goal = to, progress } = agents[i];
    const a = road.nodes[from],
      b = road.nodes[to];
    if (
      !a ||
      !b ||
      ![from, to, speed, goal].every(Number.isFinite) ||
      (progress !== undefined && !Number.isFinite(progress))
    )
      throw TypeError('Invalid network agent ' + i);
    initial.set(
      [from, to, progress ?? Math.sqrt((b.x - a.x) ** 2 + (b.z - a.z) ** 2) * 0.5, speed, goal],
      5 * i,
    );
  }
  const host = globalThis.__tideHost?.createSimulation?.();
  try {
    if (!host?.createNetwork) throw Error('TIDE_MISSING_NETWORK: rebuild the Tide3D host');
    const nodes = new Float64Array(road.nodes.flatMap((n) => [n.x, n.z]));
    const edges = new Float64Array(road.edges.flat());
    if (regions !== undefined) {
      if (!host.createRegions) throw Error('TIDE_MISSING_REGIONS: rebuild the Tide3D host');
      const origins = new Float64Array(regions.length * 3);
      for (let i = 0; i < regions.length; i++) {
        const { x, z, speedScale = 1 } = regions[i];
        if (![x, z, speedScale].every(Number.isFinite) || speedScale <= 0)
          throw RangeError('Invalid network region ' + i);
        origins.set([x, z, speedScale], i * 3);
      }
      return host.createRegions(
        new Float64Array([offset, gap, Number(parallel)]),
        nodes,
        edges,
        initial,
        origins,
      );
    }
    return host.createNetwork(new Float64Array([offset, gap]), nodes, edges, initial);
  } finally {
    host?.free?.();
  }
}

export class RoadNetwork {
  #planner;
  #prepared = -1;
  #closures = new Closures();
  static grid(columns, rows, spacing = 20) {
    if (
      !Number.isInteger(columns) ||
      !Number.isInteger(rows) ||
      columns < 1 ||
      rows < 1 ||
      columns * rows > maxNodes ||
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
    if (
      !Array.isArray(nodes) ||
      !nodes.length ||
      nodes.length > maxNodes ||
      !Array.isArray(edges) ||
      edges.length > maxEdges
    )
      throw RangeError('Expected 1–8192 road nodes and at most 131072 edges');
    this.nodes = Object.freeze(
      Array.from(nodes, ({ x, z }) => {
        if (!Number.isFinite(x) || !Number.isFinite(z) || Math.abs(x) > 1e6 || Math.abs(z) > 1e6)
          throw RangeError('Invalid road node');
        return Object.freeze({ x, z });
      }),
    );
    const seen = new Set();
    this.edges = Object.freeze(
      Array.from(edges, (pair) => {
        if (
          !Array.isArray(pair) ||
          pair.length !== 2 ||
          !validNode(pair[0], nodes.length) ||
          !validNode(pair[1], nodes.length)
        )
          throw RangeError('Invalid road edge');
        const [a, b] = pair,
          p = this.nodes[a],
          q = this.nodes[b];
        const key = Math.min(a, b) * nodes.length + Math.max(a, b);
        if (seen.has(key) || Math.hypot(p.x - q.x, p.z - q.z) < 1e-6)
          throw RangeError('Duplicate or degenerate road edge');
        seen.add(key);
        return Object.freeze([a, b]);
      }),
    );
  }
  path(from, to, closed = -1) {
    if (!validNode(from, this.nodes.length) || !validNode(to, this.nodes.length))
      throw RangeError('Invalid route endpoint');
    const code = this.#routes(closed);
    return Array.from(this.#planner.route(from, to, code));
  }
  nextLanes(closed = -1) {
    if (this.nodes.length > denseLimit)
      throw RangeError('Use path() above the all-pairs limit of 512 nodes');
    const code = this.#routes(closed);
    return this.#planner.nextLanes(code);
  }
  #routes(closed) {
    const planner = (this.#planner ??= create(this, { agents: [] }));
    const code = this.#closures.encode(planner, closed, this.edges.length);
    const key = this.#closures.key(code);
    // The open table is permanent. Reading it should not evict a detour.
    if (code !== -1 && this.#prepared !== key) {
      planner.prepareRoute?.(code);
      this.#prepared = key;
    }
    return code;
  }
  dispose() {
    this.#planner?.free?.();
    this.#planner = undefined;
    this.#closures = new Closures();
    this.#prepared = -1;
  }
}

function pose(p, i, keys) {
  const id = p[i];
  const result = {
    id,
    x: p[i + 1],
    z: p[i + 2],
    yaw: Math.atan2(-p[i + 3] || 0, -p[i + 4] || 0),
    speed: p[i + 5],
    from: p[i + 6],
    to: p[i + 7],
    goal: p[i + 8],
    progress: p[i + 9],
    trips: p[i + 10],
  };
  if (keys) result.key = keys[id];
  return result;
}

export class NetworkFlow {
  #world;
  #edgeCount;
  #closures = new Closures();
  #regions;
  #capacity;
  #bound;
  #data;
  #agents;
  #stats;
  #ids;
  #keys;
  #bounds = new Float64Array(4);
  #windows = new Float64Array(8);
  #matrices = new Float32Array(0);
  #current;
  constructor(road, options, saved) {
    this.#regions = indexRegions(options.regions);
    this.#world = create(road, options);
    this.#edgeCount = road.edges.length;

    try {
      this.#capacity = options.agents.length * (options.regions?.length ?? 1);
      // Immutable names cross once. Draw packets keep compact scalar slots.
      if (options.agents.some((a) => a.id !== undefined)) {
        if (this.#regions) throw TypeError('Named agents require a single network');
        if (!this.#world.identify) throw Error('TIDE_MISSING_NETWORK_IDS: rebuild the Tide3D host');
        this.#keys = options.agents.map((a) => a.id);
        if (this.#keys.some((id) => typeof id !== 'string' || !id))
          throw TypeError('Expected one string ID per network agent');
        if (saved !== undefined && (typeof saved !== 'string' || !saved))
          throw TypeError('Expected a network checkpoint');
        this.#world.identify(this.#keys, saved ?? '');
      } else if (saved !== undefined) throw TypeError('A network checkpoint requires agent IDs');
      this.observe(options.view);
    } catch (e) {
      this.dispose();
      throw e;
    }
  }
  #read(count, closure, view, drawView) {
    if (!this.#world) throw Error('NetworkFlow disposed');
    let x0 = -Infinity,
      z0 = -Infinity,
      x1 = Infinity,
      z1 = Infinity;
    if (view !== undefined) {
      const { minX, minZ, maxX, maxZ } = view;
      if (![minX, minZ, maxX, maxZ].every(Number.isFinite) || minX > maxX || minZ > maxZ)
        throw RangeError('Invalid network view');
      x0 = minX;
      z0 = minZ;
      x1 = maxX;
      z1 = maxZ;
    }
    if (this.#regions) {
      if (drawView !== undefined) throw RangeError('Separate views require a single network');
      if (Array.isArray(closure)) throw RangeError('Multiple closures require a single network');
      const { region, edge: closed } = closureTarget(closure, this.#regions, this.#edgeCount);
      if (region && !this.#world.advanceRegionsIn)
        throw Error('TIDE_MISSING_REGION_TARGET: rebuild the Tide3D host');
      const packet = region
        ? this.#world.advanceRegionsIn(count, region, closed, x0, z0, x1, z1)
        : this.#world.advanceRegions(count, closed, x0, z0, x1, z1);
      return this.#retained(packet);
    }
    const closed = this.#closures.encode(this.#world, closure, this.#edgeCount);
    if (this.#bound || drawView !== undefined) {
      const windows = this.#windows;
      windows[0] = x0;
      windows[1] = z0;
      windows[2] = x1;
      windows[3] = z1;
      if (drawView === undefined) windows.copyWithin(4, 0, 4);
      else if (drawView === null) {
        windows[4] = windows[5] = -Infinity;
        windows[6] = windows[7] = Infinity;
      } else {
        const { minX, minZ, maxX, maxZ } = drawView;
        if (![minX, minZ, maxX, maxZ].every(Number.isFinite) || minX > maxX || minZ > maxZ)
          throw RangeError('Invalid network draw view');
        windows[4] = minX;
        windows[5] = minZ;
        windows[6] = maxX;
        windows[7] = maxZ;
      }
      return this.#project(count, closed);
    }
    if (this.#world.advancePacked) {
      const packet = this.#world.advancePacked(count, closed, x0, z0, x1, z1);
      const { buffer, byteOffset, byteLength } = packet;
      const visible = (byteLength - header * 8) / (17 * 4);
      if (!Number.isInteger(visible) || visible < 0) throw Error('Invalid packed network view');
      // Keep views of the same backing store. The renderer can copy all
      // transforms with one TypedArray.set per mesh, including empty views.
      const base = byteOffset + header * 8;
      this.#current = new Float32Array(buffer, base, visible * 16);
      this.#ids = new Float32Array(buffer, base + visible * 64, visible);
      this.#bounds[0] = x0;
      this.#bounds[1] = z0;
      this.#bounds[2] = x1;
      this.#bounds[3] = z1;
      this.#data = this.#agents = undefined;
      return this.#summary(new Float64Array(buffer, byteOffset, header), visible);
    }
    let data;
    if (count === 0) data = this.#world.observe(x0, z0, x1, z1);
    else if (count > 1 && this.#world.advance) {
      data = this.#world.advance(count, closed, x0, z0, x1, z1);
    } else {
      // Older hosts have only step(). Exclude all poses from intermediate reads.
      for (let i = 1; i < count; i++) this.#world.step(closed, 1e30, 1e30, 1e30, 1e30);
      data = this.#world.step(closed, x0, z0, x1, z1);
    }
    if (data.length < header || (data.length - header) % stride)
      throw Error('Invalid network packet');
    this.#data = data;
    this.#agents = this.#current = this.#ids = undefined;
    return this.#summary(data, (data.length - header) / stride);
  }
  #project(count, closed) {
    if (!this.#world.advanceBound)
      throw Error('TIDE_MISSING_NETWORK_BIND: rebuild the Tide3D host');
    const packet = this.#world.advanceBound(count, closed, this.#windows);
    for (let i = 0; i < 4; i++) this.#bounds[i] = this.#windows[i + 4];
    return this.#retained(packet);
  }
  #retained(packet) {
    if (packet.length !== 9) throw Error('Invalid network summary');
    this.#current = this.#ids = this.#data = this.#agents = undefined;
    const stats = this.#summary(packet, packet[7]);
    stats.moving = packet[8];
    stats.poseBytes = 0;
    stats.summaryBytes = packet.byteLength;
    if (this.#bound) {
      for (const mesh of this.#bound) updateInstances(mesh, stats.visible);
    }
    return stats;
  }
  #summary(data, visible) {
    const [tick, delivered, waiting, stranded, rerouted, occupants, violations] = data;
    return (this.#stats = {
      tick,
      delivered,
      waiting,
      stranded,
      rerouted,
      occupants,
      violations,
      visible,
    });
  }
  step(closed = -1, view, drawView) {
    return this.#read(1, closed, view, drawView);
  }
  advance(count, closed = -1, view, drawView) {
    if (!Number.isInteger(count) || count < 1 || count > 120)
      throw RangeError('Expected 1–120 network steps');
    return this.#read(count, closed, view, drawView);
  }
  observe(view) {
    return this.#read(0, -1, view);
  }
  get cruising() {
    return this.#world?.cruising?.() ?? 0;
  }
  get workerCount() {
    return this.#world?.workers?.() ?? 1;
  }
  get exportWorkerCount() {
    return this.#world?.exportWorkers?.() ?? 1;
  }
  get workerLimit() {
    return this.#world?.workerLimit?.() ?? this.workerCount;
  }
  get stats() {
    return this.#stats;
  }
  idAt(index) {
    if (!this.#world) throw Error('NetworkFlow disposed');
    if (!validNode(index, this.#stats.visible)) throw RangeError('Invalid visible slot');
    if (this.#regions) return this.agents[index].id;
    if (!this.#ids && !this.#data) return this.#world.visibleId(index);
    return this.#ids ? this.#ids[index] : this.#data[header + stride * index];
  }
  #named() {
    if (!this.#world) throw Error('NetworkFlow disposed');
    if (!this.#keys) throw Error('Expected a network with agent IDs');
  }
  keyAt(index) {
    this.#named();
    return this.#keys[this.idAt(index)];
  }
  [networkSource]() {
    this.#named();
    return this.#world;
  }
  get(key) {
    this.#named();
    if (typeof key !== 'string') throw TypeError('Expected a network agent ID');
    const p = this.#world.lookup(key);
    if (this.#stats.poseBytes !== undefined) this.#stats.poseBytes += p.byteLength;
    if (!p.length) return undefined;
    if (p.length !== stride || this.#keys[p[0]] !== key)
      throw Error('Network agent identity mismatch');
    return pose(p, 0, this.#keys);
  }
  snapshot() {
    this.#named();
    return this.#world.snapshot();
  }
  get agents() {
    if (!this.#world) throw Error('NetworkFlow disposed');
    if (!this.#agents) {
      const out = [],
        p = this.#regions
          ? this.#world.observe()
          : (this.#data ?? this.#world.observe(...this.#bounds));
      if (this.#stats.poseBytes !== undefined) this.#stats.poseBytes += p.byteLength;
      if (p.length !== header + stride * this.#stats.visible || p[0] !== this.#stats.tick)
        throw Error('Network snapshot out of sync');
      for (let i = header; i < p.length; i += stride) out.push(pose(p, i, this.#keys));
      this.#agents = out;
    }
    return this.#agents;
  }
  // One writer per mesh. The JS instance buffer remains untouched until
  // unbind() followed by an explicit sync(). Rendering borrows the Rust world.
  bind(...meshes) {
    if (!this.#world) throw Error('NetworkFlow disposed');
    if (this.#bound) throw Error('NetworkFlow already bound');
    if (!meshes.length) throw TypeError('Expected an InstancedMesh');
    const kind = this.#regions ? 'regions' : 'network';
    const counts = meshes.map((mesh) => mesh?.count);
    let attached = 0;
    try {
      for (const mesh of meshes) {
        bindInstances(this.#world, kind, mesh, this.#capacity, this.#stats.visible);
        attached++;
      }
      if (!this.#regions && this.#stats.poseBytes === undefined) {
        // Convert the current packed view without stepping or changing the selection.
        this.#windows.set(this.#bounds);
        this.#windows.set(this.#bounds, 4);
        this.#project(0, -1);
      }
      this.#bound = meshes;
    } catch (error) {
      for (let i = 0; i < attached; i++) {
        unbindInstances(meshes[i]);
        meshes[i].count = counts[i];
      }
      throw error;
    }
    return this;
  }
  unbind() {
    if (this.#bound) for (const mesh of this.#bound) unbindInstances(mesh);
    this.#bound = undefined;
  }
  sync(...meshes) {
    if (!this.#world) throw Error('NetworkFlow disposed');
    const p = this.#data,
      n = this.#stats.visible;
    if (this.#bound || meshes.some((mesh) => mesh?.[instanceSource]))
      throw Error('NetworkFlow owns this draw. Call unbind() before sync()');
    if (
      !meshes.length ||
      meshes.some((mesh) => !mesh?.isInstancedMesh || mesh.instanceMatrix.count < n)
    )
      throw RangeError('Expected an InstancedMesh large enough for this view');
    if (this.#stats.poseBytes !== undefined && !this.#current) {
      const matrices = this.#world.transforms();
      if (matrices.length !== n * 16) throw Error('Invalid network transform packet');
      this.#stats.poseBytes += matrices.byteLength;
      this.#current = matrices;
    }
    if (!this.#current) {
      const size = n * 16;
      if (this.#matrices.length < size)
        this.#matrices = new Float32Array(Math.max(size, 2 * this.#matrices.length));
      const a = this.#matrices;
      // For a -Z oriented model, the local X axis is its right-hand normal.
      for (let i = header, k = 0; i < p.length; i += stride, k += 16) {
        const dx = p[i + 3],
          dz = p[i + 4];
        a[k] = -dz;
        a[k + 2] = dx;
        a[k + 5] = 1;
        a[k + 8] = -dx;
        a[k + 10] = -dz;
        a[k + 12] = p[i + 1];
        a[k + 14] = p[i + 2];
        a[k + 15] = 1;
      }
      this.#current = a.length === size ? a : a.subarray(0, size);
    }
    for (const mesh of meshes) {
      mesh.count = n;
      mesh.instanceMatrix.array.set(this.#current);
      mesh.instanceMatrix.needsUpdate = true;
      mesh.boundingBox = mesh.boundingSphere = null;
    }
    return n;
  }
  dispose() {
    this.unbind();
    this.#world?.free?.();
    this.#world =
      this.#regions =
      this.#closures =
      this.#matrices =
      this.#ids =
      this.#keys =
      this.#current =
      this.#data =
      this.#agents =
        undefined;
  }
}
