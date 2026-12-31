// TSL graph construction and validation. No GPU resource ownership.
import { NodeExpression, uniform } from './node-expressions.js';

const node = (op, ...args) => new NodeExpression(op, args);
export const normalView = node('normalView'),
  roughness = node('roughness'),
  metalness = node('metalness'),
  velocity = node('velocity'),
  velocityViewZ = node('velocityViewZ'),
  screenUV = node('screenUV');
export const packNormalToOctahedral = (n) => node('octEncode', n);
export const unpackOctahedralToNormal = (n) => node('octDecode', n);
export const packNormalToRGB = (n) => node('normalRGB', n);
export const colorSpaceToWorking = (n, space) => node('toWorking', n, space);
export const sample = (fn) => fn(screenUV);
export const mrt = (channels) => ({ isMRT: true, channels });
export const reprojectedBeauty = (beauty, pre) => node('reprojection', beauty, pre);
export const builtinIndirectSpecularContext = (reflection) => node('indirectSpecular', reflection);
export const smaa = (source) => node('edgeAA', source);

class ReflectionTexture extends NodeExpression {
  constructor(effect, blur) {
    super('reflection', [], effect);
    this.blur = blur;
  }
  sample(uv) {
    if (uv !== screenUV) throw Error('Screen reflections require screenUV');
    return this;
  }
  get aaa() {
    return node('aaa', this);
  }
}

export function ssr(input, depth, normal, options = {}) {
  const [beauty, pre] = input?.op === 'reprojection' ? input.args : [input, input];
  if (
    !beauty?.isScenePass ||
    !pre?.isScenePass ||
    beauty.camera !== pre.camera ||
    beauty.scene !== pre.scene
  )
    throw Error('SSR requires color and surface data from the same scene and camera');
  if (pre === beauty && (depth || normal || Object.keys(options).length || beauty.outputs))
    throw Error('Use a separate packed normal pass for custom SSR inputs');
  if (pre !== beauty) {
    const channels = pre.outputs?.channels;
    const mr = options.metalnessNode?.args?.[0];
    const normalRead = normal?.args?.[0]?.args?.[0];
    if (
      !channels ||
      channels.output?.op !== 'octEncode' ||
      channels.output.args[0] !== normalView ||
      depth?.pass !== pre ||
      depth.value !== 'depth' ||
      normal?.op !== 'octDecode' ||
      normal.args[0]?.op !== 'xy' ||
      normalRead?.op !== 'sample' ||
      normalRead.args[0]?.pass !== pre ||
      normalRead.args[0].value !== 'output' ||
      normalRead.args[1] !== screenUV ||
      options.metalnessNode?.op !== 'r' ||
      channels[mr?.value]?.op !== 'vec2' ||
      Object.keys(options).some((k) => !['camera', 'metalnessNode', 'binaryRefine'].includes(k)) ||
      Object.entries(channels).some(
        ([k, n]) =>
          k !== 'output' &&
          k !== mr?.value &&
          !(n?.op === 'vec3' && n.args[0] === velocity && n.args[1] === velocityViewZ),
      ) ||
      options.camera !== pre.camera ||
      mr?.pass !== pre ||
      channels[mr.value]?.args[0] !== metalness ||
      channels[mr.value]?.args[1] !== roughness
    )
      throw Error(
        'Expected an oct-encoded normal prepass with depth and packed metalness/roughness',
      );
  }
  const effect = node('ssr', beauty);
  return Object.assign(effect, {
    temporal: input?.op === 'reprojection',
    quality: uniform(0.5),
    intensity: uniform(1),
    maxDistance: uniform(1),
    thickness: uniform(0.03),
    blurQuality: 1,
    binaryRefine: !!options.binaryRefine,
    getTextureNode: () => new ReflectionTexture(effect, false),
    getBlurredTextureNode: (width = roughness) => {
      if (
        width !== roughness &&
        (width?.op !== 'g' ||
          width.args[0]?.pass !== pre ||
          width.args[0] !== options.metalnessNode?.args[0])
      )
        throw Error('Unsupported SSR blur input');
      return new ReflectionTexture(effect, true);
    },
  });
}

function radialGradient(scene) {
  const bg = scene.backgroundNode;
  if (bg?.op !== 'mix') return null;
  const [inner, outer, t] = bg.args;
  const [dist, low, high, a, b] = t.args;
  if (
    !inner.value?.isColor ||
    !outer.value?.isColor ||
    t.op !== 'remap' ||
    dist?.op !== 'distance' ||
    dist.args[0] !== screenUV ||
    dist.args[1].value !== 0.5 ||
    !(high?.value > low?.value) ||
    a?.value !== 0 ||
    b?.value !== 1 ||
    scene.background?.isTexture
  )
    throw Error('Expected a radial screen-space color gradient');

  return { inner: inner.value, outer: outer.value, low: low.value, high: high.value };
}

export function reflectionGraph(output) {
  const aa = output?.op === 'edgeAA';
  const source = aa ? output.args[0] : output;
  if (source?.op === 'passTexture' && source.value !== 'output')
    throw Error('Only scene color can be displayed directly');
  const ctx = (source?.pass ?? source)?.contextNode;
  let n = ctx?.op === 'indirectSpecular' ? ctx.args[0] : source;
  let blur = 1,
    mode = 0;
  if (n?.op === 'mix') {
    const [a, b, f] = n.args;
    if (!a?.value || a.value !== b?.value || a.blur || !b.blur || !Number.isFinite(f.value))
      throw Error('Expected a blend of raw and filtered SSR from the same pass');
    blur = f.value;
    n = a;
  } else if (n?.op === 'vec4' && ['rgb', 'aaa'].includes(n.args[0]?.op)) {
    mode = n.args[0].op === 'aaa' ? 2 : 1;
    n = n.args[0].args[0];
    if (n?.op !== 'reflection') throw Error('Unsupported reflection debug view');
    blur = +n.blur;
  } else if (n?.op === 'reflection') blur = +n.blur;
  const effect = n?.op === 'reflection' ? n.value : n;
  if (effect?.op !== 'ssr') {
    if ((source?.pass ?? source)?.outputs)
      throw Error('Packed attachments require a supported screen-space effect');
    if (ctx || aa) throw Error('Unsupported indirect specular or antialiasing input');
    const pass = source?.pass ?? source;
    if (pass?.isScenePass && pass.scene.backgroundNode?.op === 'mix') {
      const disabled = ssr(pass);
      disabled.intensity.value = 0;
      return {
        backgroundOnly: true,
        effect: disabled,
        beauty: pass,
        blur: 0,
        aa: false,
        mode: 0,
        gradient: radialGradient(pass.scene),
      };
    }
    return null;
  }
  const beauty = effect.args[0];
  if (ctx && beauty !== (source?.pass ?? source))
    throw Error('SSR cannot sample another scene pass');
  return { effect, beauty, blur, aa, mode, gradient: radialGradient(beauty.scene) };
}
