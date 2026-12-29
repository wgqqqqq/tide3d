import { bindInstances, updateInstances, unbindInstances } from './instance-binding.js';

function packet(values) {
  if (!(values instanceof Uint32Array || values instanceof Float32Array) || !values.length)
    throw TypeError('Expected a nonempty Float32Array or Uint32Array');
  return new Uint32Array(values.buffer, values.byteOffset, values.length).slice();
}

function projection(update) {
  // The simple path assigns one invocation to one vec4, with a world-space
  // translation and one application-owned scalar. No scene-specific fields.
  return `
@group(0) @binding(0) var<storage,read_write> rows: array<vec4f>;
@group(0) @binding(2) var<storage,read> controls: array<f32>;
@group(0) @binding(3) var<storage,read_write> matrices: array<u32>;
@group(0) @binding(5) var<uniform> config: vec4u;
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) index:vec3u) {
  let i=index.x;
  if i>=arrayLength(&rows) {return;}
  var p=rows[i];
  let dt=1.0/60.0;
  for(var substep=0u;substep<config.x;substep++) {
    ${update}
  }
  rows[i]=p;
  if i>=config.z {return;}
  let start=i*17u;
  for(var k=0u;k<16u;k++) { matrices[start+k]=select(0u,0x3f800000u,k%5u==0u); }
  matrices[start+12u]=bitcast<u32>(p.x);
  matrices[start+13u]=bitcast<u32>(p.y);
  matrices[start+14u]=bitcast<u32>(p.z);
  matrices[start+16u]=(config.y<<24u)|0xffffffu;
}`;
}

// Resources belong to the bound mesh, not its transient draw batch. Changing
// camera, material slot or visible prefix must never rewind the simulation.
export class GpuKernel {
  #seed;
  #pending = 0;
  #revision = 0;
  #submitted = -1;
  get isGpuKernel() {
    return true;
  }
  #clock = 0;
  #control;
  #dirty = false;
  #visible;
  #capacity;
  #mesh;
  #owner;
  #resident;
  constructor({
    state,
    update,
    shader,
    groups,
    data = new Uint32Array(1),
    controls = new Uint32Array(1),
    reportWords = 1,
  }) {
    if (typeof update === 'string') {
      if (
        shader !== undefined ||
        groups !== undefined ||
        !(state instanceof Float32Array) ||
        state.length % 4
      )
        throw TypeError('update expects Float32Array [x, y, z, w, ...] and no custom dispatch');
      this.#capacity = state.length / 4;
      groups = Math.ceil(this.#capacity / 64);
      shader = projection(update);
    }
    if (
      typeof shader !== 'string' ||
      !shader.trim() ||
      !Number.isInteger(groups) ||
      groups < 1 ||
      groups > 65535 ||
      !Number.isSafeInteger(reportWords) ||
      reportWords < 1 ||
      reportWords > 0xffffffff
    )
      throw TypeError('Invalid GPU kernel, group count or report size');
    this.#control = packet(controls);
    this.#seed = { shader, groups, state: packet(state), data: packet(data), reportWords };
  }
  get tick() {
    return this.#clock;
  }
  #live() {
    if (!this.#seed) throw Error('GpuKernel disposed');
  }
  bind(mesh, visible = this.#capacity ?? mesh?.count) {
    this.#live();
    if (this.#mesh || this.#resident)
      throw Error('GpuKernel already bound or used for standalone compute');
    if (!mesh?.material || Array.isArray(mesh.material) || mesh.material.transparent)
      throw TypeError('GpuKernel expects a single opaque material');
    const capacity = this.#capacity ?? mesh.instanceMatrix?.count;
    if (!Number.isSafeInteger(visible) || visible < 1 || visible > capacity)
      throw RangeError('Invalid visible prefix');
    this.#mesh = bindInstances(
      { submit: (...args) => this.#submit(...args) },
      'kernel',
      mesh,
      capacity,
      visible,
    );
    this.#capacity = capacity;
    this.#visible = visible;
    return this;
  }
  controls(values) {
    this.#live();
    if (this.#pending) throw Error('Render pending steps before changing controls');
    const next = packet(values);
    if (next.length !== this.#control.length) throw RangeError('Control length cannot change');
    this.#control = next;
    this.#dirty = true;
    this.#revision++;
    if (this.#mesh) updateInstances(this.#mesh, this.#visible);
    return this;
  }
  step(steps = 1, visible = this.#visible) {
    this.#live();
    if (!this.#mesh) throw Error('Bind a mesh before stepping');
    if (!Number.isInteger(steps) || steps < 0 || steps + this.#pending > 120)
      throw RangeError('Expected at most 120 pending fixed steps');
    if (!Number.isSafeInteger(visible) || visible < 1 || visible > this.#capacity)
      throw RangeError('Invalid visible prefix');
    if (steps || this.#visible !== visible) this.#revision++;
    this.#pending += steps;
    this.#clock += steps;
    this.#visible = visible;
    updateInstances(this.#mesh, visible);
    return this;
  }
  [Symbol.for('tide3d.compute')](host, steps) {
    this.#live();
    if (this.#mesh || this.#capacity !== undefined)
      throw Error('Use step and render for instance kernels');
    if (!Number.isSafeInteger(steps) || steps < 0 || steps > 120)
      throw RangeError('Expected 0–120 fixed steps');
    this.#revision++;
    this.#prepare(host, { transferCalls: 0, transferBytes: 0 });
    this.#run(host, 0, 0, 0, steps);
    this.#clock += steps;
  }
  #run(host, id, slot, visible, steps) {
    const bytes = this.#resident.submit
      ? this.#resident.submit(id, slot, visible, steps)
      : host.run_kernel(this.#resident, id, slot, visible, steps);
    this.#submitted = this.#revision;
    return bytes;
  }
  #prepare(host, counters) {
    this.#live();
    if (this.#owner && host !== this.#owner)
      throw Error('GpuKernel is resident on a different renderer');
    if (!host.create_kernel) throw Error('GpuKernel requires a Tide3D compute renderer');
    let bytes = 0;
    if (!this.#resident) {
      const { shader, groups, state, data, reportWords } = this.#seed;
      this.#resident = host.create_kernel(shader, groups, state, data, this.#control, reportWords);
      this.#owner = host;
      this.#seed = {};
      this.#dirty = false;
      bytes = state.byteLength + data.byteLength + this.#control.byteLength;
      counters.transferCalls++;
      counters.transferBytes += bytes;
    }
    if (this.#dirty) {
      this.#resident.controls(this.#control);
      this.#dirty = false;
      bytes += this.#control.byteLength;
      counters.transferCalls++;
      counters.transferBytes += this.#control.byteLength;
    }
    return bytes;
  }
  #submit(backend, batch, slot, counters, matrix) {
    this.#live();
    const host = backend.kernelOwner ?? backend;
    for (let i = 0; i < 16; i++)
      if (matrix[i] !== +(i % 5 === 0))
        throw Error('GpuKernel requires an identity mesh world transform');
    if (this.#mesh.material.transparent) throw Error('GpuKernel requires an opaque material');
    counters.boundBatches++;
    counters.boundInstances += this.#visible;
    const bytes = this.#prepare(host, counters);
    if (
      !this.#pending &&
      batch.state?.kernel === this &&
      batch.state.slot === slot &&
      batch.state.visible === this.#visible &&
      batch.state.revision === this.#revision
    )
      return bytes;
    const config = this.#run(host, batch.id, slot, this.#visible, this.#pending);
    counters.transferCalls++;
    this.#pending = 0;
    batch.state = { kernel: this, slot, visible: this.#visible, revision: this.#revision };
    return bytes + config;
  }
  #rendered() {
    this.#live();
    if (!this.#resident || this.#pending || this.#submitted !== this.#revision)
      throw Error('Render before reading the kernel report');
    return this.#resident;
  }
  read() {
    const kernel = this.#rendered();
    if (!kernel.read) throw Error('Use readAsync() on WebGPU');
    return kernel.read();
  }
  async readAsync() {
    const kernel = this.#rendered();
    return kernel.ticket ? kernel.ticket().read() : kernel.read();
  }
  dispose() {
    unbindInstances(this.#mesh);
    this.#resident?.free();
    this.#mesh = this.#seed = this.#control = this.#resident = this.#owner = undefined;
  }
}
