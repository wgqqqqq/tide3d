import {
  instanceSource,
  bindInstances,
  updateInstances,
  unbindInstances,
} from './instance-binding.js';
// Rust owns longitudinal progress and manoeuvres. Keep the latest view only;
// game objects are materialised on demand, never used as simulation inputs.
export class Flow {
  #world;
  #capacity;
  #bound;
  #zone;
  #length;
  #packet;
  #stats;
  #agents;
  #route;
  #matrices;
  #start;
  #span;

  constructor({
    length,
    offset = 1.8,
    gap = 4.5,
    acceleration = 8,
    changeSeconds = 0.75,
    zone,
    agents,
    view,
  }) {
    this.#zone = zone !== undefined;
    this.#length = length;
    const config = [
      length,
      offset,
      gap,
      acceleration,
      changeSeconds,
      ...(this.#zone ? [zone.start, zone.end, zone.side] : [0, length, 1]),
    ];
    if (!Array.isArray(agents) || !config.every(Number.isFinite))
      throw TypeError('Expected Flow agents and finite path options');
    this.#capacity = agents.length;
    const initial = new Float64Array(4 * agents.length);
    for (let i = 0; i < agents.length; i++) {
      const { s, side, cruise, speed = 0 } = agents[i];
      const row = [s, side, cruise, speed];
      if (!row.every(Number.isFinite)) throw TypeError('Invalid flow agent ' + i);
      initial.set(row, i * 4);
    }
    const host = globalThis.__tideHost?.createSimulation?.();
    try {
      if (!host?.createFlow) throw Error('TIDE_MISSING_FLOW: rebuild the Tide3D host');
      this.#world = host.createFlow(new Float64Array(config), initial);
      this.observe(view);
    } catch (e) {
      this.dispose();
      throw e;
    } finally {
      host?.free?.();
    }
  }
  #apply(advance, closed, { start = 0, span = this.#length } = {}) {
    if (!this.#world) throw Error('Flow disposed');
    if (!Number.isFinite(start) || !Number.isFinite(span) || span < 0)
      throw RangeError('Invalid flow view');
    if (typeof closed !== 'boolean' || (closed && !this.#zone))
      throw TypeError('Expected boolean closure and a configured zone');
    const packet = this.#bound
      ? this.#world.advanceBound(advance, closed, start, span)
      : advance
        ? this.#world.step(closed, start, span)
        : this.#world.observe(start, span);
    if (this.#bound ? packet.length !== 6 : packet.length < 5 || (packet.length - 5) % 6)
      throw Error('Invalid flow packet');
    this.#start = start;
    this.#span = span;
    this.#packet = this.#bound ? undefined : packet;
    this.#agents = undefined;
    this.#matrices = undefined;
    const [tick, passes, changes, waiting, violations] = packet;
    this.#stats = {
      tick,
      passes,
      changes,
      waiting,
      violations,
      visible: this.#bound ? packet[5] : (packet.length - 5) / 6,
    };
    if (this.#bound) {
      this.#stats.poseBytes = 0;
      this.#stats.summaryBytes = packet.byteLength;
      updateInstances(this.#bound, this.#stats.visible);
    }
    return this.#stats;
  }
  step(closed = false, view) {
    return this.#apply(true, closed, view);
  }
  observe(view) {
    return this.#apply(false, false, view);
  }
  get stats() {
    return this.#stats;
  }
  get agents() {
    if (!this.#world) throw Error('Flow disposed');
    if (!this.#agents) {
      if (!this.#packet) {
        const packet = this.#world.observe(this.#start, this.#span);
        if (packet.length !== 5 + 6 * this.#stats.visible || packet[0] !== this.#stats.tick)
          throw Error('Flow snapshot out of sync');
        this.#stats.poseBytes += packet.byteLength;
        this.#packet = packet;
      }
      const view = [],
        p = this.#packet;
      for (let i = 5; i < p.length; i += 6)
        view.push({
          id: p[i],
          s: p[i + 1],
          x: p[i + 2],
          speed: p[i + 3],
          side: p[i + 4],
          braking: !!p[i + 5],
        });
      this.#agents = view;
    }
    return this.#agents;
  }
  #setRoute(route) {
    if (this.#route !== route || !route) {
      if (!route?.closed || route.length !== this.#length || route.segments > 65536)
        throw RangeError('Expected matching closed Route with at most 65536 segments');
      const samples = new Float64Array(3 * route.segments);
      for (let i = 0; i < route.segments; i++)
        route.center((i * route.length) / route.segments).toArray(samples, i * 3);
      this.#world.bindPath(route.tangentStep, samples);
      this.#route = route;
      this.#matrices = undefined;
    }
  }
  bind(mesh, route) {
    if (!this.#world) throw Error('Flow disposed');
    if (this.#bound) throw Error('Flow already bound');
    if (!this.#world.advanceBound) throw Error('TIDE_MISSING_FLOW_BIND: rebuild the Tide3D host');
    this.#setRoute(route);
    this.#bound = bindInstances(this.#world, 'flow', mesh, this.#capacity, this.#stats.visible);
    try {
      this.observe({ start: this.#start, span: this.#span });
    } catch (error) {
      this.unbind();
      throw error;
    }
    return this;
  }
  unbind() {
    unbindInstances(this.#bound);
    this.#bound = undefined;
  }
  sync(mesh, route) {
    if (!this.#world) throw Error('Flow disposed');
    if (this.#bound || mesh?.[instanceSource]) throw Error('Call unbind() before sync()');
    const n = this.#stats.visible;
    if (!mesh?.isInstancedMesh || mesh.instanceMatrix.count < n)
      throw RangeError('Expected an InstancedMesh large enough for this flow view');
    this.#setRoute(route);
    if (!this.#matrices && this.#stats.poseBytes !== undefined) this.#stats.poseBytes += 64 * n;
    const data = (this.#matrices ??= this.#world.matrices(this.#start, this.#span));
    if (data.length !== 16 * n) throw Error('Flow instance view out of sync');
    mesh.count = n;
    mesh.instanceMatrix.array.set(data);
    mesh.instanceMatrix.needsUpdate = true;
    mesh.boundingSphere = mesh.boundingBox = null;
    return n;
  }
  dispose() {
    this.unbind();
    this.#world?.free?.();
    this.#world = this.#route = this.#matrices = undefined;
  }
}
