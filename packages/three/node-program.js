// Fixed-width camera records for driven/nodes.wgsl. A distinct instruction
// owns each result. Reusing a node, including toVar(), reuses its register.
import { Color, SRGBColorSpace } from './three.core.js';
import { comparisons, componentWrite, predicateWidth, widthOf } from './node-expressions.js';

const inputs = {
  uv: [1, 2],
  positionLocal: [35, 3],
  positionWorld: [2, 3],
  normalWorldGeometry: [3, 3],
  cameraPosition: [4, 3],
  frontFacing: [50, 1],
};
const codes = {
  add: 9,
  sub: 10,
  mul: 11,
  div: 12,
  min: 13,
  max: 14,
  pow: 15,
  step: 16,
  mod: 17,
  sin: 18,
  cos: 19,
  abs: 20,
  oneMinus: 21,
  negate: 22,
  fract: 23,
  floor: 24,
  ceil: 25,
  sqrt: 26,
  oscSine: 29,
  mix: 32,
  clamp: 33,
  smoothstep: 34,
  lessThan: 36,
  greaterThan: 37,
  atan2: 51,
  atan: 52,
  select: 53,
  branchSelect: 53,
  not: 54,
  and: 55,
  or: 56,
  equal: 58,
  notEqual: 59,
  lessThanEqual: 60,
  greaterThanEqual: 61,
  all: 62,
  any: 63,
};

function compile(m, sample, webGLDepth) {
  const code = [],
    uniforms = [],
    literals = new Map(),
    expressions = new Map(),
    textures = new Set();
  let nodes = new Map(),
    stageStart = 0,
    outputStage = false;
  let base = m.colorNode ? null : m.map;
  let data = m.roughnessNode ? null : m.roughnessMap;
  const emit = (op, width, a = 0, b = 0, c = 0) => {
    // Share pure operations even when their graph objects differ. Register
    // zero is a valid input. Uniform payloads and stage writes stay distinct.
    const key = op && width ? [op, width, a, b, c].join(',') : null;
    if (key && expressions.has(key)) return expressions.get(key);
    const index = (code.length - stageStart) / 6;
    code.push(op, a, b, c, 0, 0);
    const result = { index, width };
    if (key) expressions.set(key, result);
    return result;
  };
  let requiresProgram = !!(
    m.positionNode ||
    m.worldNormalNode ||
    m.emissiveNode ||
    m.directGainNode ||
    m.indirectGainNode ||
    m.planarReflectionNode ||
    m.maskNode ||
    m.maskShadowNode ||
    m.outputNode ||
    m.receivedShadowPositionNode
  );
  let alpha;
  const withAlpha = (rgb, a) => {
    if (!alpha) {
      alpha = emit(0, 4);
      code[stageStart + alpha.index * 6 + 4] = 1;
    }
    // Promote a vec3 to vec4 with w=1, independently of unused lanes.
    return emit(32, 4, rgb.index, (a ?? alpha).index, alpha.index);
  };
  const visit = (n) => {
    if (!nodes.has(n)) nodes.set(n, build(n));
    return nodes.get(n);
  };
  const build = (n) => {
    const { op, value } = n;
    if (op === 'var') return visit(n.args[0]);
    if (op === 'output') {
      if (!outputStage) throw TypeError('output may only be read in outputNode');
      return emit(48, 4);
    }
    if (Object.hasOwn(inputs, op)) return emit(...inputs[op]);
    if (n.isLiteral) {
      const key = Object.is(value, -0) ? '-0' : value;
      if (!literals.has(key)) {
        const offset = code.length + 1;
        literals.set(key, emit(0, 1));
        code.fill(value, offset, offset + 4);
      }
      return literals.get(key);
    }
    if (op === 'uniform' || op === 'time') {
      const width = op === 'time' ? 1 : widthOf(value);
      uniforms.push({ offset: code.length + 1, node: n, width });
      return emit(0, width);
    }
    if (op === 'texture') {
      textures.add(n);
      const map = sample(n);
      if (!map) return null;
      if (map === base || (!base && m.colorNode)) {
        base = map;
        return emit(5, 4);
      }
      if (
        m.isMeshStandardMaterial &&
        map.colorSpace !== SRGBColorSpace &&
        (map === data || (!data && m.roughnessNode))
      ) {
        data = map;
        return emit(6, 4);
      }
      return null;
    }
    const args = n.args.map(visit);
    if (!args.length || args.includes(null)) return null;
    const [a, b] = args;
    const indices = args.map((x) => x.index);
    if (/^(?:[xyzw]{1,4}|[rgba]{1,4})$/.test(op)) {
      const lanes = [...op].map((x) => Math.max('xyzw'.indexOf(x), 'rgba'.indexOf(x)));
      if (lanes.some((i) => i >= a.width)) return null;
      let mask = 0;
      for (let i = 0; i < 4; i++) mask |= lanes[i % lanes.length] << (2 * i);
      return emit(7, lanes.length, a.index, mask);
    }
    if (op === 'saturation') {
      if (a.width < 3 || b.width !== 1) throw TypeError('saturation expects RGB and a scalar');
      return emit(57, 3, ...indices);
    }
    if (
      Object.hasOwn(comparisons, op) ||
      ['branchSelect', 'select', 'all', 'any', 'and', 'or'].includes(op)
    ) {
      const size = predicateWidth(
        op,
        args.map((x) => x.width),
      );
      if (op === 'all' || op === 'any') return emit(codes[op], 1, a.index, a.width);
      return emit(op === 'select' && a.width > 1 ? 64 : codes[op], size, ...indices);
    }
    if (op === 'mxNoise' || op === 'mxNoise3') {
      if ((a.width !== 2 && a.width !== 3) || b.width !== 1 || args[2].width !== 1)
        throw TypeError(
          'MaterialX noise expects a vec2 or vec3 and scalar lacunarity and diminish',
        );
      requiresProgram = true;
      const octaves = emit(0, 1);
      code[stageStart + octaves.index * 6 + 1] = value;
      const settings = emit(8, 3, octaves.index, b.index, args[2].index);
      // MaterialX uses 3D noise. Explicitly extend 2D UVs with zero
      // rather than reading the swizzle's unspecified third register lane.
      let p = a;
      if (a.width === 2)
        p = emit(
          8,
          3,
          emit(7, 1, a.index, 0).index,
          emit(7, 1, a.index, 85).index,
          emit(0, 1).index,
        );
      return emit(op === 'mxNoise' ? 38 : 39, op === 'mxNoise' ? 1 : 3, p.index, settings.index);
    }
    if (op.startsWith('set.')) {
      const parts = componentWrite(op, a.width, b.width).map(([slot, lane]) =>
        emit(7, 1, indices[slot], lane * 85),
      );
      if (a.width === 1) return parts[0];
      const xyz = emit(8, Math.min(3, a.width), ...parts.slice(0, 3).map((p) => p.index));
      return a.width === 4 ? withAlpha(xyz, parts[3]) : xyz;
    }
    if (op === 'vec4') {
      if (a.width === 3 && (args.length === 1 || (args.length === 2 && b.width === 1)))
        return withAlpha(a, b);
      if (args.length === 4 && args.every((x) => x.width === 1))
        return withAlpha(emit(8, 3, ...indices.slice(0, 3)), args[3]);
      if (args.length === 1 && (a.width === 1 || a.width === 4)) return { ...a, width: 4 };
      return null;
    }
    if (/^vec[23]$/.test(op)) {
      const width = Number(op[3]);
      if (args.length === 1 && (a.width === 1 || a.width >= width)) return { ...a, width };
      if (args.length !== width || !args.every((x) => x.width === 1)) return null;
      return emit(8, width, ...indices);
    }
    if (op === 'length' || op === 'distance') {
      if (![2, 3].includes(a.width) || (b && b.width !== a.width)) return null;
      const delta = b ? emit(10, a.width, ...indices) : a;
      const squared = emit(a.width === 3 ? 30 : 31, 1, delta.index, delta.index);
      return emit(26, 1, squared.index);
    }
    if (op === 'normalize' || op === 'dot') {
      if (![2, 3].includes(a.width) || (b && b.width !== a.width)) return null;
      return op === 'dot'
        ? emit(a.width === 3 ? 30 : 31, 1, ...indices)
        : emit(a.width === 3 ? 27 : 28, a.width, ...indices);
    }
    const width = Math.max(...args.map((x) => x.width));
    for (let i = 0; i < args.length; i++) {
      if (args[i].width === 1 || args[i].width === width) continue;
      if (width !== 4 || args[i].width !== 3 || !['add', 'sub', 'mul', 'div'].includes(op))
        return null;
      indices[i] = withAlpha(args[i]).index;
    }
    if (op === 'remap' || op === 'remapClamp') {
      const [, lo, hi, start, end] = indices;
      const delta = emit(10, width, a.index, lo);
      const span = emit(10, width, hi, lo);
      let t = emit(12, width, delta.index, span.index);
      if (op === 'remapClamp') {
        const zero = emit(0, 1);
        const one = emit(21, 1, zero.index);
        t = emit(33, width, t.index, zero.index, one.index);
      }
      return emit(32, width, start, end, t.index);
    }
    return Object.hasOwn(codes, op) ? emit(codes[op], width, ...indices) : null;
  };
  for (const [slot, id] of [
    ['positionNode', 69],
    ['colorNode', 40],
    ['opacityNode', 41],
    ['roughnessNode', 42],
    ['metalnessNode', 43],
    ['maskNode', webGLDepth ? 46 : 44],
    ['maskShadowNode', 45],
    ['receivedShadowPositionNode', 47],
    ['worldNormalNode', 65],
    ['emissiveNode', 66],
    ['directGainNode', 67],
    ['indirectGainNode', 68],
    ['planarReflectionNode', 70],
  ]) {
    if (!m[slot]) continue;
    const item = visit(m[slot]);
    if (id === 69 && code.some((op,i)=>i%6===0 && [5,6,50].includes(op)))
      throw TypeError('positionNode cannot sample fragment textures or frontFacing');
    if (item && id >= 44 && id <= 46 && item.width !== 1)
      throw TypeError(slot + ' requires a scalar condition');
    const width = id === 47 || (id >= 65 && id <= 69) ? 3 : 1;
    if (!item || (id === 40 ? item.width === 2 : item.width !== width)) return null;
    emit(id, 0, item.index, item.width);
  }
  if (code.length > 48 * 6) return null;
  // Run output expressions after lighting, never in shadow maps. Their
  // register file starts fresh, including any shared subexpressions.
  stageStart = code.length;
  if (m.outputNode) {
    nodes = new Map();
    literals.clear();
    expressions.clear();
    alpha = undefined;
    outputStage = true;
    const result = visit(m.outputNode);
    if (!result || result.width === 2) return null;
    emit(49, 0, result.index, result.width);
  }
  if (!code.length || code.length - stageStart > 48 * 6) return null;
  const view = Object.create(m, { isNodeEffect: { value: false } });
  view.tideProgram = code;
  view.tideReadsUV = code.some((op, i) => i % 6 === 0 && op === 1);
  view.tideOutputCount = (code.length - stageStart) / 6;
  view.requiresProgram = requiresProgram;
  if (m.colorNode) {
    view.color = new Color(1, 1, 1);
    view.map = base;
  }
  if (m.opacityNode) {
    view.opacity = 1;
    view.alphaMap = null;
  }
  if (m.roughnessNode) {
    view.roughness = 1;
    view.roughnessMap = data;
  }
  if (m.metalnessNode) {
    view.metalness = 1;
    view.metalnessMap = null;
  }
  return { view, uniforms, textures, webGLDepth, map: m.map, rough: m.roughnessMap };
}

export function programSurface(m, elapsed, sample, webGLDepth) {
  let cache = m.nodeProgram.fragment;
  if (
    !cache ||
    cache.webGLDepth !== webGLDepth ||
    cache.map !== m.map ||
    cache.rough !== m.roughnessMap
  ) {
    cache = m.nodeProgram.fragment = compile(m, sample, webGLDepth);
    if (!cache) return null;
  }
  const { view, uniforms, textures } = cache;
  for (const n of textures) if (!sample(n)) return null;
  const code = view.tideProgram;
  for (const { offset, node, width } of uniforms) {
    const v = node.op === 'time' ? elapsed : node.value;
    if (widthOf(v) !== width) throw TypeError('Node uniform changed type');
    if (width === 1) code.fill(v, offset, offset + 4);
    else v.toArray(code, offset);
  }
  return view;
}
