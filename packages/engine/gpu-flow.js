import { bindInstances, unbindInstances, updateInstances } from './instance-binding.js';

// Non-interacting render particles. The clock is shared, while every
// renderer owns its own GPU allocations and last submitted tick.
export class GpuFlow {
  #rows;
  #bounds;
  #mesh;
  #tick = 0;
  constructor({ bounds, particles }) {
    if (
      !bounds ||
      bounds.length !== 4 ||
      !Array.from(bounds).every((v) => Number.isFinite(v) && Math.abs(v) <= 16384)
    )
      throw TypeError('GpuFlow expects finite [minX, minZ, maxX, maxZ] within ±16384');
    this.#bounds = new Float32Array(bounds);
    const unit = (v) => Math.sign(v) * Math.round(Math.abs(v) * 1024);
    const [x, z, right, top] = this.#bounds.map(unit);
    if (x >= right || z >= top)
      throw RangeError('GpuFlow bounds must have positive extent at 1/1024 resolution');
    if (!(particles instanceof Float32Array) || !particles.length || particles.length % 4)
      throw TypeError('GpuFlow expects nonempty Float32Array [x, z, vx, vz, ...]');
    for (let i = 0; i < particles.length; i++) {
      const v = particles[i];
      if (!Number.isFinite(v) || ((i & 3) < 2 && Math.abs(v) > 16384))
        throw RangeError('Invalid GpuFlow particle at row ' + (i >> 2));
    }
    this.#rows = particles.slice();
  }
  get tick() {
    return this.#tick;
  }
  get count() {
    return this.#rows?.length / 4 || 0;
  }
  bind(mesh) {
    if (!this.#rows) throw Error('GpuFlow disposed');
    if (this.#mesh) throw Error('GpuFlow already bound');
    if (Array.isArray(mesh?.material)) throw TypeError('GpuFlow requires a single material');
    this.#mesh = bindInstances(
      {
        submit: (backend, batch, slot, counters, matrix) =>
          this.#submit(backend, batch, slot, counters, matrix),
      },
      'autonomous',
      mesh,
      this.count,
      this.count,
    );
    return this;
  }
  step(steps = 1) {
    if (!Number.isSafeInteger(steps) || steps < 0)
      throw RangeError('Expected a nonnegative step count');
    return this.seek(this.#tick + steps);
  }
  seek(tick) {
    if (!this.#rows) throw Error('GpuFlow disposed');
    if (!Number.isSafeInteger(tick) || tick < 0 || tick > 0xffffffff)
      throw RangeError('GpuFlow tick must fit an unsigned 32-bit integer');
    if (this.#tick !== tick) {
      this.#tick = tick;
      if (this.#mesh) updateInstances(this.#mesh, this.count);
    }
    return this;
  }
  restart() {
    return this.seek(0);
  }
  unbind() {
    unbindInstances(this.#mesh);
    this.#mesh = null;
    return this;
  }
  dispose() {
    this.unbind();
    this.#rows = null;
  }
  #submit(backend, batch, slot, counters, matrix) {
    for (let i = 0; i < 16; i++)
      if (matrix[i] !== (i % 5 === 0 ? 1 : 0))
        throw Error('GpuFlow requires an identity mesh world transform');
    if (!backend.sync_autonomous || !backend.seek_autonomous)
      throw Error('GpuFlow requires a Tide3D compute renderer');
    counters.boundBatches++;
    counters.boundInstances += this.count;
    let bytes = 0;
    let state = batch.state;
    if (state?.gpuFlow !== this || state.slot !== slot) {
      bytes = backend.sync_autonomous(batch.id, slot, this.#bounds, this.#rows);
      counters.transferCalls++;
      counters.transferBytes += this.#rows.byteLength + this.#bounds.byteLength;
      batch.state = state = { gpuFlow: this, slot, tick: 0 };
    }
    if (state.tick !== this.#tick) {
      bytes += backend.seek_autonomous(batch.id, this.#tick);
      counters.transferCalls++;
      state.tick = this.#tick;
    }
    return bytes;
  }
}
