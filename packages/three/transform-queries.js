import { instanceSource, validateInstanceSource } from './instances.js';

// Match the Rust packet decoder. The recorder and the single-row interpreter
// share these operation numbers. Constants, time and input columns use 0..2.
export const scalarOps = [
  ['add', 3, (x, y) => x + y],
  ['sub', 4, (x, y) => x - y],
  ['mul', 5, (x, y) => x * y],
  ['div', 6, (x, y) => x / y],
  ['sin', 7, Math.sin],
  ['cos', 8, Math.cos],
  ['neg', 9, (x) => -x],
  ['min', 10, Math.min],
  ['max', 11, Math.max],
  ['sqrt', 12, Math.sqrt],
  ['abs', 13, Math.abs],
];
const operations = [];
for (const [, opcode, fn] of scalarOps) operations[opcode] = fn;

function reader({ program, data, count }) {
  const end = program.length - 12;
  const width = (data.length - 1) / count;
  const values = new Float64Array(end / 3);
  const local = new Float32Array(16);
  local[15] = 1;
  return (index, time, matrix) => {
    const row = 1 + index * width;
    for (let i = 0; i < end; i += 3) {
      const op = program[i],
        a = program[i + 1],
        b = program[i + 2];
      if (op === 0) values[i / 3] = a;
      else if (op === 1) values[i / 3] = time;
      else if (op === 2) values[i / 3] = data[row + a];
      else values[i / 3] = operations[op](values[a], values[b]);
    }
    // Match TransformProgram::write_instances. Round only the final affine
    // matrix, transposing its three rows into three.js column-major storage.
    for (let i = 0; i < 12; i++) {
      const j = (i % 4) * 4 + Math.floor(i / 4);
      local[j] = values[program[end + i]];
      if (!Number.isFinite(local[j])) throw RangeError('Non-finite transform result');
    }
    return matrix.fromArray(local);
  };
}

// Only this mesh borrows query methods. Ordinary instances keep the upstream
// prototype, even when they share the same instanceMatrix attribute.
export function bindQueries(mesh, source) {
  const raycast = mesh.raycast;
  let read;
  const bounds = {};
  function clearBounds() {
    bounds.box = bounds.sphere = bounds.picking = null;
  }
  function check() {
    if (mesh[instanceSource] !== source) throw Error('Detached TransformBatch query');
    validateInstanceSource(mesh, source);
  }
  function getMatrixAt(index, matrix) {
    check();
    if (!Number.isInteger(index) || index < 0 || index >= source.count)
      throw RangeError('Invalid TransformBatch instance index');
    read ??= reader(source);
    try {
      return read(index, source.world.time, matrix);
    } catch (error) {
      // Three writes bounds incrementally. Discard any partial result on failure.
      clearBounds();
      throw error;
    }
  }
  function setMatrixAt() {
    throw Error('Unbind TransformBatch before calling setMatrixAt');
  }
  function current() {
    check();
    const { time } = source.world;
    const { geometry } = mesh;
    if (!Object.is(time, bounds.time) || bounds.geometry !== geometry) {
      bounds.time = time;
      bounds.geometry = geometry;
      clearBounds();
    }
    return bounds;
  }
  function pick(raycaster, hits) {
    const b = current();
    const parent = mesh.matrixWorld.elements;
    if (!parent.every((x) => Number.isFinite(Math.fround(x))))
      throw RangeError('Non-finite TransformBatch parent');
    if (b.sphere !== null) return raycast.call(mesh, raycaster, hits);
    // Three computes and caches a sphere on the first ray. Keep that cache
    // private so a pick cannot change transparent draw ordering.
    b.sphere = b.picking;
    try {
      const result = raycast.call(mesh, raycaster, hits);
      b.picking = b.sphere;
      return result;
    } finally {
      b.sphere = null;
    }
  }
  const bound = (key) => ({
    configurable: true,
    enumerable: true,
    get: () => current()[key],
    set(value) {
      current()[key] = value;
      if (key === 'sphere') bounds.picking = null;
    },
  });
  const queries = {
    getMatrixAt: { configurable: true, value: getMatrixAt },
    setMatrixAt: { configurable: true, value: setMatrixAt },
    raycast: { configurable: true, value: pick },
    boundingSphere: bound('sphere'),
    boundingBox: bound('box'),
  };
  const previous = {};
  for (const key of Object.keys(queries)) {
    const descriptor = Object.getOwnPropertyDescriptor(mesh, key);
    if (!descriptor) continue;
    if (!descriptor.configurable) throw TypeError('TransformBatch cannot bind fixed ' + key);
    previous[key] = descriptor;
  }
  Object.defineProperty(mesh, instanceSource, { configurable: true, value: source });
  Object.defineProperties(mesh, queries);
  return () => {
    delete mesh[instanceSource];
    for (const key of Object.keys(queries)) delete mesh[key];
    Object.defineProperties(mesh, previous);
  };
}
