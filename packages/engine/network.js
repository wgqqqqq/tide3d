// One Rust simulation per flow. An observation contains global counters plus
// the selected positions. Neither editing the view nor reading it advances time.
const regionOwner = Symbol.for('tide3d.network.regions');
const header = 7,
  stride = 11;
const validNode = (id, n) => Number.isInteger(id) && id >= 0 && id < n;
function checkEdge(id, n) {
  if (id !== -1 && !validNode(id, n)) throw RangeError('Invalid closed edge');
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
    if (!Array.isArray(nodes) || !nodes.length || nodes.length > 512 || !Array.isArray(edges))
      throw RangeError('Expected 1–512 road nodes and a list of edges');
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
    checkEdge(closed, this.edges.length);
    const planner = (this.#planner ??= create(this, { agents: [] }));
    // The open table is permanent. Reading it should not evict a detour.
    if (closed !== -1 && this.#prepared !== closed) {
      planner.prepareRoute?.(closed);
      this.#prepared = closed;
    }
    return Array.from(planner.route(from, to, closed));
  }
  dispose() {
    this.#planner?.free?.();
    this.#planner = undefined;
    this.#prepared = -1;
  }
}

export class NetworkFlow {
  #world;
  #edgeCount;
  #regional;
  #capacity;
  #bound;
  #workerCount = 1;
  #data;
  #agents;
  #stats;
  #ids;
  #bounds = new Float64Array(4);
  #matrices = new Float32Array(0);
  #current;
  constructor(road, options) {
    this.#world = create(road, options);
    this.#edgeCount = road.edges.length;
    this.#regional = options.regions !== undefined;
    try {
      if (this.#regional) {
        this.#capacity = options.agents.length * options.regions.length;
        this.#workerCount = this.#world.workers();
      }
      this.observe(options.view);
    } catch (e) {
      this.dispose();
      throw e;
    }
  }
  #read(count, closed, view) {
    if (!this.#world) throw Error('NetworkFlow disposed');
    checkEdge(closed, this.#edgeCount);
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
    if (this.#regional) {
      const packet = this.#world.advanceRegions(count, closed, x0, z0, x1, z1);
      if (packet.length !== 9) throw Error('Invalid regional network summary');
      this.#current = this.#agents = undefined;
      const stats = this.#summary(packet, packet[7]);
      stats.moving = packet[8];
      stats.poseBytes = 0;
      stats.summaryBytes = packet.byteLength;
      if (this.#bound) {
        const source = this.#bound[regionOwner];
        source.count = this.#bound.count = stats.visible;
        source.revision++;
      }
      return stats;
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
  step(closed = -1, view) {
    return this.#read(1, closed, view);
  }
  advance(count, closed = -1, view) {
    if (!Number.isInteger(count) || count < 1 || count > 120)
      throw RangeError('Expected 1–120 network steps');
    return this.#read(count, closed, view);
  }
  observe(view) {
    return this.#read(0, -1, view);
  }
  get workerCount() {
    return this.#workerCount;
  }
  get stats() {
    return this.#stats;
  }
  idAt(index) {
    if (!this.#world) throw Error('NetworkFlow disposed');
    if (!validNode(index, this.#stats.visible)) throw RangeError('Invalid visible slot');
    if (this.#regional) return this.agents[index].id;
    return this.#ids ? this.#ids[index] : this.#data[header + stride * index];
  }
  get agents() {
    if (!this.#world) throw Error('NetworkFlow disposed');
    if (!this.#agents) {
      const out = [],
        p = this.#regional
          ? this.#world.observe()
          : (this.#data ?? this.#world.observe(...this.#bounds));
      if (this.#regional) this.#stats.poseBytes += p.byteLength;
      if (p.length !== header + stride * this.#stats.visible || p[0] !== this.#stats.tick)
        throw Error('Network snapshot out of sync');
      for (let i = header; i < p.length; i += stride) {
        out.push({
          id: p[i],
          x: p[i + 1],
          z: p[i + 2],
          yaw: Math.atan2(-p[i + 3] || 0, -p[i + 4] || 0),
          speed: p[i + 5],
          from: p[i + 6],
          to: p[i + 7],
          goal: p[i + 8],
          progress: p[i + 9],
          trips: p[i + 10],
        });
      }
      this.#agents = out;
    }
    return this.#agents;
  }
  // One writer per mesh. The JS instance buffer remains untouched until
  // unbind() followed by an explicit sync(). Rendering borrows the Rust world.
  bind(mesh) {
    if (!this.#world) throw Error('NetworkFlow disposed');
    if (!this.#regional) throw Error('NetworkFlow.bind requires regions');
    if (this.#bound || mesh?.[regionOwner]) throw Error('NetworkFlow already bound');
    if (
      !mesh?.isInstancedMesh ||
      mesh.instanceMatrix.count < this.#capacity ||
      mesh.instanceColor ||
      mesh.morphTexture ||
      mesh.material?.isShaderMaterial
    )
      throw TypeError(
        'Expected a full-capacity InstancedMesh without per-instance colors, morphs or custom shaders',
      );
    const matrix = mesh.instanceMatrix;
    Object.defineProperty(mesh, regionOwner, {
      configurable: true,
      value: {
        world: this.#world,
        revision: 0,
        count: this.#stats.visible,
        matrix,
        version: matrix.version,
        array: matrix.array,
        cull: mesh.frustumCulled,
      },
    });
    this.#bound = mesh;
    mesh.frustumCulled = false;
    mesh.count = this.#stats.visible;
    return this;
  }
  unbind() {
    const mesh = this.#bound;
    if (!mesh) return;
    mesh.count = 0;
    mesh.frustumCulled = mesh[regionOwner].cull;
    delete mesh[regionOwner];
    this.#bound = undefined;
  }
  sync(...meshes) {
    if (!this.#world) throw Error('NetworkFlow disposed');
    const p = this.#data,
      n = this.#stats.visible;
    if (this.#bound || meshes.some((mesh) => mesh?.[regionOwner]))
      throw Error('NetworkFlow owns this draw. Call unbind() before sync()');
    if (
      !meshes.length ||
      meshes.some((mesh) => !mesh?.isInstancedMesh || mesh.instanceMatrix.count < n)
    )
      throw RangeError('Expected an InstancedMesh large enough for this view');
    if (this.#regional && !this.#current) {
      const matrices = this.#world.transforms();
      if (matrices.length !== n * 16) throw Error('Invalid regional transform packet');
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
      this.#matrices =
      this.#ids =
      this.#current =
      this.#data =
      this.#agents =
        undefined;
  }
}
