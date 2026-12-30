import { instanceSource } from './instances.js';

// Record scalar expressions once. Slots are local to this program and only
// point backwards. The Rust evaluator consumes rows without calling into JS.
function compile(build) {
  const code = [],
    slots = new Map(),
    columns = new Map(),
    refs = new WeakMap();
  function operand(x) {
    return refs.get(scalar(x));
  }
  function emit(op, a = 0, b = 0) {
    const key = [op, Object.is(a, -0) ? '-0' : a, b].join(',');
    if (slots.has(key)) return slots.get(key);
    if (slots.size >= 1024) throw RangeError('TransformBatch exceeds 1024 expressions');
    const i = slots.size;
    const scalar = Object.freeze({
      add: (x) => emit(3, i, operand(x)),
      sub: (x) => emit(4, i, operand(x)),
      mul: (x) => emit(5, i, operand(x)),
      div: (x) => emit(6, i, operand(x)),
      sin: () => emit(7, i),
      cos: () => emit(8, i),
      neg: () => emit(9, i),
      min: (x) => emit(10, i, operand(x)),
      max: (x) => emit(11, i, operand(x)),
      sqrt: () => emit(12, i),
      abs: () => emit(13, i),
      valueOf() {
        throw TypeError('Use TransformBatch scalar methods such as time.mul(2)');
      },
    });
    slots.set(key, scalar);
    refs.set(scalar, i);
    code.push(op, a, b);
    return scalar;
  }
  const pose = build({
    time: emit(1),
    attribute(name) {
      if (typeof name !== 'string' || !name.length) throw TypeError('Expected a named attribute');
      if (!columns.has(name)) columns.set(name, columns.size);
      return emit(2, columns.get(name));
    },
  });
  if (
    !pose ||
    !Object.keys(pose).length ||
    Object.keys(pose).some((k) => !['position', 'rotation', 'order', 'scale'].includes(k))
  )
    throw TypeError('Return a TransformBatch pose with position, rotation or scale');
  const { position = [0, 0, 0], rotation = [0, 0, 0], order = 'XYZ', scale = 1 } = pose;
  if (!['XYZ', 'YXZ', 'ZXY', 'ZYX', 'YZX', 'XZY'].includes(order))
    throw RangeError('Invalid Euler order');
  const sizes = Array.isArray(scale) ? scale : [scale, scale, scale];
  if ([position, rotation, sizes].some((v) => !Array.isArray(v) || v.length !== 3))
    throw TypeError('Expected three components for position, rotation or scale');
  // Post-multiply basis columns in Three's Euler order, then apply local scale.
  function scalar(v) {
    if (refs.has(v)) return v;
    if (!Number.isFinite(v))
      throw TypeError('Expected a finite number or a scalar from this TransformBatch');
    return emit(0, v);
  }
  const rows = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  for (const axis of order) {
    const i = 'XYZ'.indexOf(axis),
      j = (i + 1) % 3,
      k = (i + 2) % 3;
    if (rotation[i] === 0) continue;
    const angle = scalar(rotation[i]),
      c = angle.cos(),
      s = angle.sin();
    for (const row of rows) {
      // Eliminate structural zeros of the basis while constructing the
      // rotation, without simplifying user expressions such as 0 / time.
      const a = row[j],
        b = row[k];
      if (a === 0 && b === 0) continue;
      const product = (v, factor) => (v === 1 ? factor : scalar(v).mul(factor));
      if (a === 0) {
        row[j] = product(b, s);
        row[k] = product(b, c);
      } else if (b === 0) {
        row[j] = product(a, c);
        row[k] = product(a, s).neg();
      } else {
        row[j] = product(a, c).add(product(b, s));
        row[k] = product(b, c).sub(product(a, s));
      }
    }
  }
  const outputs = rows.flatMap((r, i) => [
    ...r.map((v, j) => operand(sizes[j] === 1 ? v : scalar(v).mul(sizes[j]))),
    operand(position[i]),
  ]);
  return { program: Float64Array.from([...code, ...outputs]), names: [...columns.keys()] };
}

function submit(backend, batch, slot, counters, matrix) {
  const { time } = this.world;
  counters.boundBatches++;
  counters.boundInstances += this.count;
  const last = batch.state;
  const bound = last?.source === this;
  const same = bound && last.matrix.every((x, i) => x === matrix[i]);
  if (same && Object.is(last.time, time) && last.slot === slot) return 0;
  if (!backend.transform_setup || !backend.transform_sync)
    throw Error('TransformBatch requires a matching Tide3D renderer');
  const parent = same ? last.parent : Float32Array.from(matrix);
  if (!bound) {
    backend.transform_setup(batch.id, this.program, this.data);
    counters.transferCalls++;
    counters.transferBytes += this.program.byteLength + this.data.byteLength;
    // Setup has replaced the previous binding even if evaluation now fails.
    batch.state = null;
  }
  const bytes = backend.transform_sync(batch.id, slot, parent, time);
  counters.transferCalls++;
  counters.transferBytes += parent.byteLength;
  batch.state = {
    source: this,
    slot,
    time,
    parent,
    matrix: same ? last.matrix : Array.from(matrix),
  };
  return bytes;
}

export class TransformBatch {
  #compiled;
  #time = 0;
  #meshes = new Set();
  #release = (e) => this.unbind(e.target);

  constructor(build) {
    this.#compiled = compile(build);
  }
  get time() {
    return this.#time;
  }
  set time(t) {
    if (!Number.isFinite(t)) throw TypeError('Expected finite TransformBatch time');
    this.#time = t;
  }

  bind(mesh, attributes = {}) {
    if (mesh?.[instanceSource]) throw Error('InstancedMesh already bound');
    if (
      !mesh?.isInstancedMesh ||
      mesh.instanceColor ||
      mesh.morphTexture ||
      mesh.material?.isShaderMaterial
    )
      throw TypeError(
        'Expected an InstancedMesh without instance colors, morphs or custom shaders',
      );
    const { count, instanceMatrix: matrix } = mesh;
    if (!Number.isSafeInteger(count) || count < 1 || count > matrix.count || count > 1_000_000)
      throw RangeError('TransformBatch requires 1 to 1000000 instances within matrix capacity');
    const { program, names } = this.#compiled;
    const data = new Float64Array(1 + count * names.length);
    data[0] = count;
    names.forEach((name, j) => {
      const values = attributes[name];
      const constant = Number.isFinite(values);
      if (!constant && values?.length !== count)
        throw RangeError('Expected one ' + name + ' value per instance');
      for (let i = 0; i < count; i++) {
        const v = constant ? values : values[i];
        if (!Number.isFinite(v)) throw TypeError('Expected finite values for ' + name);
        data[1 + i * names.length + j] = v;
      }
    });
    const value = {
      world: this,
      program,
      data,
      submit,
      count,
      matrix,
      version: matrix.version,
      array: matrix.array,
      cull: mesh.frustumCulled,
    };
    Object.defineProperty(mesh, instanceSource, { configurable: true, value });
    mesh.frustumCulled = false;
    this.#meshes.add(mesh);
    mesh.addEventListener('dispose', this.#release);
    return this;
  }

  unbind(mesh) {
    if (!this.#meshes.delete(mesh)) return;
    mesh.removeEventListener('dispose', this.#release);
    if (mesh[instanceSource]?.world !== this) return;
    mesh.frustumCulled = mesh[instanceSource].cull;
    delete mesh[instanceSource];
  }

  dispose() {
    for (const mesh of this.#meshes) this.unbind(mesh);
  }
}
