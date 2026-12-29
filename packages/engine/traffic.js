// Only configuration and display data live in JS. The native simulation holds
// lane ownership, route choices and the delivery cursor across scene changes.
export class MirroredCircuit {
  #world;
  #stats;
  #matrices;

  constructor({ count, origin = [0, 0, 0], scale = 1, pairsPerRow = 16 }, saved) {
    if (
      !Array.isArray(origin) ||
      origin.length !== 3 ||
      ![count, ...origin, scale, pairsPerRow].every(Number.isFinite)
    )
      throw TypeError('Expected finite traffic count, origin, scale and pairsPerRow');
    if (
      saved !== undefined &&
      (!Array.isArray(saved) ||
        saved.length !== count + 12 ||
        saved.some((n) => !Number.isInteger(n) || n < 0 || n > 0xffffffff))
    )
      throw TypeError('Invalid traffic snapshot');
    const host = globalThis.__tideHost?.createSimulation?.();
    try {
      if (!host?.createTraffic) throw Error('TIDE_MISSING_TRAFFIC: rebuild the Tide3D game host');
      this.#world = host.createTraffic(
        new Float64Array([1, count, ...origin, scale, pairsPerRow]),
        new Uint32Array(saved ?? 0),
      );
      this.#apply(this.#world.observe());
    } finally {
      host?.free?.();
    }
  }
  #apply(packet) {
    const h = new Uint32Array(packet.buffer, packet.byteOffset, 12);
    if (h[0] !== 1 || packet.length !== 12 + h[1] * 16) throw Error('Invalid traffic response');
    this.#matrices = packet.subarray(12);
    this.#stats = {
      tick: h[2] + h[3] * 4294967296,
      active: h[1],
      moving: h[9],
      deliveries: h[4] + h[5] * 4294967296,
      delivered: h[8],
      detours: h[6] + h[7] * 4294967296,
      yielding: h[10],
      checksum: h[11],
    };
  }
  get stats() {
    return this.#stats;
  }
  get matrices() {
    return this.#matrices;
  }
  step(closed = false) {
    if (!this.#world) throw Error('Traffic disposed');
    if (typeof closed !== 'boolean') throw TypeError('Expected boolean traffic closure');
    this.#apply(this.#world.step(closed));
    return this.#stats;
  }
  snapshot() {
    if (!this.#world) throw Error('Traffic disposed');
    return Array.from(this.#world.snapshot());
  }
  dispose() {
    this.#world?.free?.();
    this.#world = undefined;
  }
}

// Backwards-compatible name for the original v1 preset.
export { MirroredCircuit as Traffic };
