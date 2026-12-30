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
  lessThan(x) {
    return call('lessThan', this, x);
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
    return call('var', this);
  }
  toInspector(name) {
    this.name = name;
    return this;
  }
}
for (const op of ['x', 'y', 'z', 'w', 'r', 'g', 'b', 'a', 'xy', 'xyz', 'rgb', 'rgba'])
  Object.defineProperty(NodeExpression.prototype, op, {
    configurable: true,
    get() {
      return call(op, this);
    },
  });

export function asNode(x) {
  return x instanceof NodeExpression ? x : uniform(x);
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
export const positionWorld = new NodeExpression('positionWorld');
export const normalWorldGeometry = new NodeExpression('normalWorldGeometry');
export const output = new NodeExpression('output');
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
let rangeId = 0;
export function range(a, b) {
  const node = call('range', a, b);
  node.salt = Math.imul(rangeId++, 0x85ebca6b) >>> 0;
  return node;
}
