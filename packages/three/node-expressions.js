// Shared typed leaves and graph operations for material, pass and compute nodes.
// Only the uniforms are live. Composing nodes never mutates input expressions.
import { Color } from './three.core.js';

export class NodeExpression {
  constructor(op, args = [], value) {
    this.op = op;
    this.args = args;
    this.value = value;
  }
  add(x) {
    return call('add', this, x);
  }
  sub(x) {
    return call('sub', this, x);
  }
  mul(x) {
    return call('mul', this, x);
  }
  div(x) {
    return call('div', this, x);
  }
  mod(x) {
    return call('mod', this, x);
  }
  greaterThan(x) {
    return greaterThan(this, x);
  }
  lessThan(x) {
    return lessThan(this, x);
  }
  greaterThanEqual(x) {
    return greaterThanEqual(this, x);
  }
  lessThanEqual(x) {
    return lessThanEqual(this, x);
  }
  equal(x) {
    return equal(this, x);
  }
  notEqual(x) {
    return notEqual(this, x);
  }
  all() {
    return all(this);
  }
  any() {
    return any(this);
  }
  atan(x) {
    return atan(this, x);
  }
  and(x) {
    return call('and', this, x);
  }
  or(x) {
    return call('or', this, x);
  }
  not() {
    return call('not', this);
  }
  select(yes, no) {
    return select(this, yes, no);
  }
  distance(x) {
    return call('distance', this, x);
  }
  negate() {
    return call('negate', this);
  }
  dot(x) {
    return call('dot', this, x);
  }
  fract() {
    return fract(this);
  }
  floor() {
    return floor(this);
  }
  ceil() {
    return ceil(this);
  }
  sqrt() {
    return sqrt(this);
  }
  pow2() {
    return pow2(this);
  }
  length() {
    return length(this);
  }
  saturate() {
    return saturate(this);
  }
  mix(a, b) {
    return mix(a, b, this);
  }
  step(edge) {
    return step(edge, this);
  }
  abs() {
    return call('abs', this);
  }
  clamp(a = 0, b = 1) {
    return call('clamp', this, a, b);
  }
  max(x) {
    return max(this, x);
  }
  min(x) {
    return min(this, x);
  }
  normalize() {
    return normalize(this);
  }
  sin() {
    return sin(this);
  }
  cos() {
    return cos(this);
  }
  oneMinus() {
    return call('oneMinus', this);
  }
  pow(x) {
    return call('pow', this, x);
  }
  smoothstep(a, b) {
    return smoothstep(a, b, this);
  }
  remap(a, b, c = 0, d = 1) {
    return call('remap', this, a, b, c, d);
  }
  remapClamp(a, b, c = 0, d = 1) {
    return call('remapClamp', this, a, b, c, d);
  }
  toVar() {
    return new Local(this);
  }
  toInspector(name) {
    this.name = name;
    return this;
  }
}
// Capture each version as an immutable expression. Earlier reads cannot
// see subsequent writes or introduce cycles into the shader graph.
class Local extends NodeExpression {
  constructor(initial) {
    super('var', [call('var', initial)]);
  }
  assign(value) {
    if (this === output && !writeLocal) throw TypeError('Assign output inside Fn');
    const next = asNode(value);
    this.args[0] = call('var', writeLocal ? writeLocal(this, this.args[0], next) : next);
    return this;
  }
  addAssign(value) {
    return this.assign(this.add(value));
  }
  mulAssign(value) {
    return this.assign(this.mul(value));
  }
}
for (const op of [
  'x',
  'y',
  'z',
  'w',
  'r',
  'g',
  'b',
  'a',
  'xy',
  'yz',
  'xz',
  'zw',
  'zzz',
  'xxx',
  'yyy',
  'xyz',
  'rgb',
  'rgba',
])
  Object.defineProperty(NodeExpression.prototype, op, {
    configurable: true,
    get() {
      const read = call(op, this);
      if (this instanceof Local) {
        const write = (v) => {
          if (new Set(op).size !== op.length)
            throw TypeError('Repeated lanes in swizzle assignment');
          return this.assign(call('set.' + op, this, v));
        };
        read.assign = write;
        read.addAssign = (v) => write(read.add(v));
        read.mulAssign = (v) => write(read.mul(v));
      }
      return read;
    },
  });

// Map component writes to the prior value or the corresponding RHS lane.
// The material bytecode and the standalone GLSL path share this operation.
export function componentWrite(op, width, rhs) {
  const slots = [...op.slice(4)].map((x) => Math.max('xyzw'.indexOf(x), 'rgba'.indexOf(x)));
  if (slots.some((i) => i >= width) || (rhs !== 1 && slots.length !== rhs))
    throw TypeError('Invalid swizzle assignment ' + op.slice(4));
  return Array.from({ length: width }, (_, i) => {
    const j = slots.indexOf(i);
    return j < 0 ? [0, i] : [1, rhs === 1 ? 0 : j];
  });
}

export function asNode(x) {
  if (x instanceof Local) return x.args[0];
  if (x instanceof NodeExpression) return x;
  const node = uniform(x);
  // Implicit numeric operands are constants in TSL. Only these can share
  // registers by value. Explicit uniforms with equal values may diverge.
  if (typeof x === 'number') {
    node.isLiteral = true;
    Object.defineProperty(node, 'value', { writable: false });
  }
  return node;
}
function call(op, ...args) {
  return new NodeExpression(op, args.map(asNode));
}
export function widthOf(x) {
  if (Number.isFinite(x)) return 1;
  if (x?.isVector2) return 2;
  if (x?.isColor || x?.isVector3) return 3;
  if (x?.isVector4) return 4;
  throw TypeError('Expected a finite scalar, vector or color uniform');
}
export function uniform(x) {
  if (x instanceof NodeExpression && x.op === 'uniform') x = x.value;
  widthOf(x);
  return new NodeExpression('uniform', [], x);
}
export function texture(map, coord) {
  if (!map?.isTexture || map.isCubeTexture || map.isData3DTexture || map.isDataArrayTexture)
    throw TypeError('Expected a 2D texture');
  return new NodeExpression('texture', coord == null ? [] : [asNode(coord)], map);
}
export const time = new NodeExpression('time');
export const cameraPosition = new NodeExpression('cameraPosition');
export const positionLocal = new NodeExpression('positionLocal');
export const positionWorld = new NodeExpression('positionWorld');
export const normalWorldGeometry = new NodeExpression('normalWorldGeometry');
// Output is writable during Fn graph construction. Snapshot it before
// returning so a later call cannot modify a previously compiled material.
let writeLocal;
export const output = new Local(new NodeExpression('output'));
export function expressionScope(fn, write) {
  const saved = output.args[0],
    parent = writeLocal;
  writeLocal = write;
  try {
    const result = fn();
    return result instanceof Local ? asNode(result) : result;
  } finally {
    writeLocal = parent;
    if (!parent) output.args[0] = saved;
  }
}

export const frontFacing = new NodeExpression('frontFacing');
export const PI = uniform(Math.PI);
export const TWO_PI = uniform(2 * Math.PI);
export const atan = (y, x) => (x === undefined ? call('atan', y) : call('atan2', y, x));
export const equal = (a, b) => call('equal', a, b);
export const notEqual = (a, b) => call('notEqual', a, b);
export const lessThan = (a, b) => call('lessThan', a, b);
export const greaterThan = (a, b) => call('greaterThan', a, b);
export const lessThanEqual = (a, b) => call('lessThanEqual', a, b);
export const greaterThanEqual = (a, b) => call('greaterThanEqual', a, b);
export const all = (x) => call('all', x);
export const any = (x) => call('any', x);
// Control flow requires a scalar even though explicit select accepts vectors.
export const branchSelect = (test, yes, no) => call('branchSelect', test, yes, no);
export const select = (test, yes, no) => call('select', test, yes, no);
export const comparisons = {
  equal: '==',
  notEqual: '!=',
  lessThan: '<',
  greaterThan: '>',
  lessThanEqual: '<=',
  greaterThanEqual: '>=',
};
// Use one shape contract for the surface and standalone shader compilers.
// Reject ambiguous vector padding before it can affect a branch or a mask.
export function predicateWidth(op, widths) {
  if (op === 'all' || op === 'any') {
    if (widths[0] === 1) throw TypeError(op + ' expects a vector');
    return 1;
  }
  if (op === 'branchSelect' && widths[0] !== 1)
    throw TypeError('If and Switch require a scalar condition');
  const size = Math.max(...widths);
  if ((op === 'and' || op === 'or') && size !== 1)
    throw TypeError(op + ' expects scalar conditions. Reduce vectors with all() or any()');
  if (widths.some((w) => w !== 1 && w !== size))
    throw TypeError(op + ' expects matching vector widths or scalars');
  return size;
}
export const color = (...x) => uniform(new Color(...x));
export const float = (x = 0) => asNode(x);
export const vec2 = (...x) => call('vec2', ...x);
export const vec3 = (...x) => call('vec3', ...x);
export const vec4 = (...x) => call('vec4', ...x);
export const uv = () => call('uv');
export const fract = (x) => call('fract', x);
export const floor = (x) => call('floor', x);
export const ceil = (x) => call('ceil', x);
export const sqrt = (x) => call('sqrt', x);
export const pow2 = (x) => asNode(x).mul(x);
export const dot = (a, b) => call('dot', a, b);
export const length = (x) => call('length', x);
export const clamp = (x, low = 0, high = 1) => call('clamp', x, low, high);
export const saturate = (x) => clamp(x);
export const abs = (x) => call('abs', x);
export const sin = (x) => call('sin', x);
export const cos = (x) => call('cos', x);
export const normalize = (x) => call('normalize', x);
export const max = (x, y) => call('max', x, y);
export const min = (x, y) => call('min', x, y);
export const step = (a, x) => call('step', a, x);
export const smoothstep = (a, b, x) => call('smoothstep', a, b, x);
export const mix = (a, b, x) => call('mix', a, b, x);
export const normalMap = (input, scale = 1) => call('normalMap', input, scale);
export const bumpMap = (height, strength = 1) => call('bumpMap', height, strength);
export const hue = (x, angle = 1) => call('hue', x, angle);
export const saturation = (x, amount = 1) => call('saturation', x, amount);
export const oscSine = (x = time) => call('oscSine', x);
function noise(op, p = uv(), octaves = 3, lacunarity = 2, diminish = 0.5, amplitude = 1) {
  if (!Number.isInteger(octaves) || octaves < 1 || octaves > 8)
    throw RangeError('MaterialX noise supports 1 to 8 constant octaves');
  const value = call(op, p, lacunarity, diminish);
  value.value = octaves;
  return amplitude === 1 ? value : value.mul(amplitude);
}
export const mx_fractal_noise_float = (...args) => noise('mxNoise', ...args);
export const mx_fractal_noise_vec3 = (...args) => noise('mxNoise3', ...args);

let rangeId = 0;
export function range(a, b) {
  const node = call('range', a, b);
  node.salt = Math.imul(rangeId++, 0x85ebca6b) >>> 0;
  return node;
}
