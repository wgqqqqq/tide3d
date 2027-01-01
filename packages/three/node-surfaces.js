// Factor a graph into the inputs already sampled by the scene shader. Uniform
// arithmetic is evaluated once per material and view. Image data, derivatives,
// filtering and lighting (including the shadow cutout) stay on the GPU.
import { Color, Matrix3, TangentSpaceNormalMap, Vector2 } from './three.core.js';
import { programSurface } from './node-program.js';
import { widthOf } from './node-expressions.js';

const identity = new Matrix3();
function sample(node) {
  if (node?.op !== 'texture') return null;
  const map = node.value;
  if (!map?.isTexture || map.isRenderTargetTexture || map.channel !== 0) return null;
  // An explicit uv() bypasses the texture matrix in r188.
  if (node.args.length) {
    if (node.args[0].op !== 'uv') return null;
    if (map.matrixAutoUpdate) map.updateMatrix();
    if (!map.matrix.equals(identity)) return null;
  }
  return map;
}

function resize(values, n) {
  if (values.length >= n) return values.slice(0, n);
  if (values.length === 1) return Array(n).fill(values[0]);
  if (values.length === 3 && n === 4) return [...values, 1];
  return null;
}

const math = {
  add: (a, b) => a + b,
  sub: (a, b) => a - b,
  mul: (a, b) => a * b,
  div: (a, b) => a / b,
  mix: (a, b, t) => a + (b - a) * t,
  negate: (a) => -a,
  oneMinus: (a) => 1 - a,
  min: Math.min,
  max: Math.max,
  abs: Math.abs,
  sin: Math.sin,
  cos: Math.cos,
  oscSine: (a) => 0.5 - 0.5 * Math.cos(a * 2 * Math.PI),
  pow: Math.pow,
  clamp: (x, lo, hi) => Math.min(hi, Math.max(lo, x)),
};

// Return null for expressions needing the fragment compiler. Only one
// texture sample can be multiplied into a given native material slot.
function factor(node, elapsed, seen = new Map()) {
  if (!seen.has(node)) seen.set(node, evaluateFactor(node, elapsed, seen));
  return seen.get(node);
}
function evaluateFactor(node, elapsed, seen) {
  const { op, args, value } = node;
  if (op === 'uniform') {
    const values = widthOf(value) === 1 ? [value] : value.toArray();
    return { values };
  }
  if (op === 'time') return { values: [elapsed] };
  if (op === 'texture') {
    const map = sample(node);
    return map && { map, channels: 'rgba', values: [1, 1, 1, 1] };
  }
  if (!args.length) return /^vec[234]$/.test(op) ? { values: Array(Number(op[3])).fill(0) } : null;
  // A conditional write must execute on the fragment path.
  if (op === 'select' || op === 'branchSelect') return null;
  const parts = args.map((a) => factor(a, elapsed, seen));
  if (parts.includes(null)) return null;
  const [a] = parts;
  if (op === 'var') return a;
  if (/^(?:[xyzw]{1,4}|[rgba]{1,4})$/.test(op)) {
    const indices = [...op].map((x) => Math.max('xyzw'.indexOf(x), 'rgba'.indexOf(x)));
    if (indices.some((i) => i >= a.values.length)) return null;
    return {
      values: indices.map((i) => a.values[i]),
      map: a.map,
      channels: a.map && indices.map((i) => a.channels[i]).join(''),
    };
  }
  const samples = parts.filter((p) => p.map);
  if (samples.length && (op !== 'mul' || samples.length > 1)) return null;
  if (/^vec[234]$/.test(op)) {
    const n = Number(op[3]);
    const values = parts.length === 1 ? resize(a.values, n) : parts.flatMap((p) => p.values);
    return values?.length === n ? { values } : null;
  }
  if (!Object.hasOwn(math, op)) return null;
  const n = Math.max(...parts.map((p) => p.values.length));
  const arrays = parts.map((p) => resize(p.values, n));
  if (arrays.includes(null)) return null;
  const values = arrays[0].map((_, i) => math[op](...arrays.map((a) => a[i])));
  return { ...samples[0], values };
}

function factoredSurface(material, elapsed) {
  // Inherit ordinary fields (including subsequent edits) without copying the
  // material, mutating the user's map slots or changing disposal ownership.
  const view = (material.nodeProgram.surface ??= Object.create(material, {
    isNodeEffect: { value: false },
  }));
  let alpha = 1;
  if (material.colorNode) {
    const color = factor(material.colorNode, elapsed);
    if (!color) return null;
    if (color.map && color.channels !== 'rgba') {
      if (
        color.channels !== 'rgb' ||
        material.transparent ||
        material.alphaTest > 0 ||
        material.alphaToCoverage
      )
        return null;
    }
    const rgba = resize(color.values, 4);
    if (!rgba) return null;
    if (!rgba.every(Number.isFinite)) throw TypeError('Non-finite colorNode');
    if (!Object.hasOwn(view, 'color')) view.color = new Color();
    view.color.fromArray(rgba);
    view.map = color.map ?? null;
    alpha = rgba[3];
  }
  for (const [slot, key, map, channel] of [
    ['roughnessNode', 'roughness', 'roughnessMap', 'g'],
    ['metalnessNode', 'metalness', 'metalnessMap', 'b'],
    ['opacityNode', 'opacity', 'alphaMap', 'g'],
  ]) {
    if (!material[slot]) continue;
    const input = factor(material[slot], elapsed);
    if (!input || input.values.length !== 1 || (input.map && input.channels !== channel))
      return null;
    const [amount] = input.values;
    if (!Number.isFinite(amount)) throw TypeError('Non-finite ' + slot);
    if (input.map && (amount < 0 || amount > 1)) return null;
    view[key] = Math.max(0, Math.min(1, amount));
    view[map] = input.map ?? null;
  }
  view.opacity = alpha * (material.opacityNode ? view.opacity : material.opacity);
  return view;
}

export function nodeSurface(material, elapsed, webGLDepth) {
  // An unlit position graph can share the driven vertex path with the
  // lit pass, preserving instance colors and depth in selection buffers.
  if (material.isMeshBasicMaterial)
    return material.positionNode ? programSurface(material, elapsed, sample, webGLDepth) : null;
  if (material.normalNode && material.normalNode.op !== 'normalMap') return null;
  const view =
    (!material.positionNode &&
    !material.worldNormalNode &&
    !material.emissiveNode &&
    !material.directGainNode &&
    !material.indirectGainNode &&
    !material.planarReflectionNode &&
    !material.maskNode &&
    !material.maskShadowNode &&
    !material.outputNode &&
    !material.receivedShadowPositionNode
      ? factoredSurface(material, elapsed)
      : null) ?? programSurface(material, elapsed, sample, webGLDepth);
  if (!view) return null;
  if (material.normalNode) {
    const { args } = material.normalNode;
    const map = sample(args[0]);
    const scale = factor(args[1], elapsed);
    if (!map || !scale || scale.map || scale.values.length > 2) return null;
    if (!scale.values.every(Number.isFinite)) throw TypeError('Non-finite normalMap scale');
    view.normalMap = map;
    view.normalMapType = TangentSpaceNormalMap;
    if (!Object.hasOwn(view, 'normalScale')) view.normalScale = new Vector2();
    view.normalScale.fromArray(resize(scale.values, 2));
  }
  return view;
}
