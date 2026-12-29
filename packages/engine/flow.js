// Rust owns longitudinal progress and manoeuvres. Keep the latest view only;
// game objects are materialised on demand, never used as simulation inputs.
export class Flow {
  #world;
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
    const packet = advance
      ? this.#world.step(closed, start, span)
      : this.#world.observe(start, span);
    if (packet.length < 5 || (packet.length - 5) % 6) throw Error('Invalid flow packet');
    this.#start = start;
    this.#span = span;
    this.#packet = packet;
    this.#agents = undefined;
    this.#matrices = undefined;
    const [tick, passes, changes, waiting, violations] = packet;
    return (this.#stats = {
      tick,
      passes,
      changes,
      waiting,
      violations,
      visible: (packet.length - 5) / 6,
    });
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
    if (!this.#agents) {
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
  sync(mesh, route) {
    if (!this.#world) throw Error('Flow disposed');
    const n = (this.#packet.length - 5) / 6;
    if (!mesh?.isInstancedMesh || mesh.instanceMatrix.count < n)
      throw RangeError('Expected an InstancedMesh large enough for this flow view');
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
    const data = (this.#matrices ??= this.#world.matrices(this.#start, this.#span));
    if (data.length !== 16 * n) throw Error('Flow instance view out of sync');
    mesh.count = n;
    mesh.instanceMatrix.array.set(data);
    mesh.instanceMatrix.needsUpdate = true;
    mesh.boundingSphere = mesh.boundingBox = null;
    return n;
  }
  dispose() {
    this.#world?.free?.();
    this.#world = this.#route = this.#matrices = undefined;
  }
}
