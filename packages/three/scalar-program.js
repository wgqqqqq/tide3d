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

// Record one acyclic program. Slots are private to the builder. Reuse shared
// expressions and distinguish signed zeros, including in constants.
export function recordScalars(kind, limit) {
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
    if (slots.size >= limit) throw RangeError(kind + ' exceeds ' + limit + ' expressions');
    const i = slots.size;
    const scalar = {
      valueOf() {
        throw TypeError('Use ' + kind + ' scalar methods such as time.mul(2)');
      },
    };
    for (const [name, opcode, fn] of scalarOps)
      scalar[name] =
        fn.length === 1 ? () => emit(opcode, i) : (x) => emit(opcode, i, operand(x));
    Object.freeze(scalar);
    slots.set(key, scalar);
    refs.set(scalar, i);
    code.push(op, a, b);
    return scalar;
  }
  function scalar(v) {
    if (refs.has(v)) return v;
    if (!Number.isFinite(v))
      throw TypeError('Expected a finite number or a scalar from this ' + kind);
    return emit(0, v);
  }
  function input(name) {
    if (typeof name !== 'string' || !name.length)
      throw TypeError('Expected a named input or attribute');
    if (!columns.has(name)) columns.set(name, columns.size);
    return emit(2, columns.get(name));
  }
  return { code, columns, time: emit(1), input, scalar, operand };
}
