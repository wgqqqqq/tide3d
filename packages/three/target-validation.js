import {
  DepthFormat,
  AdditiveBlending,
  RGBAFormat,
  HalfFloatType,
  LessEqualDepth,
  NeverDepth,
  NotEqualDepth,
  Material,
  NoBlending,
  NormalBlending,
  UnsignedByteType,
} from './three.core.js';

export const requireValue = (ok, message) => {
  if (!ok) throw Error('Tide3D render targets: ' + message);
};
// An optional camera consumer can observe only accepted opaque draws.
// No renderer dependency on an effect, its node graph or frame lifetime.
export const observeDraw = Symbol('camera.draw');

// Sampled camera outputs have one layout. Keep the wire tags here in sync
// with CameraOutput in the Rust view decoder. Plain RGBA is the default.
export function cameraLayout(target) {
  switch (target?.tideCameraOutput) {
    case undefined:
      return 0;
    case 'color-depth':
      return 1;
    case 'normal-material':
      return 2;
    case 'reflectance-depth':
      return 3;
    case 'device-depth':
      return 4;
    default:
      throw TypeError('Unknown camera output layout');
  }
}
export function validateTarget(t) {
  requireValue(
    !cameraLayout(t) || t.texture?.type === HalfFloatType,
    'camera data requires a half-float target',
  );
  requireValue(
    t?.isWebGLRenderTarget &&
      !t.isWebGLCubeRenderTarget &&
      !t.isWebGL3DRenderTarget &&
      !t.isWebGLArrayRenderTarget &&
      t.textures.length >= 1 &&
      t.textures.length <= 4 &&
      (t.textures.length === 1 ||
        (!cameraLayout(t) &&
          t.textures.every(
            (v) =>
              v.renderTarget === t &&
              v.type === t.texture.type &&
              v.format === t.texture.format &&
              v.colorSpace === t.texture.colorSpace,
          ))) &&
      (!t.depthTexture ||
        (t.depthBuffer &&
          t.depthTexture.isDepthTexture &&
          t.depthTexture.format === DepthFormat &&
          t.depthTexture.compareFunction == null &&
          t.depthTexture.renderTarget === t &&
          t.textures.length === 1 &&
          !cameraLayout(t) &&
          t.samples < 2)) &&
      !t.stencilBuffer &&
      t.texture.format === RGBAFormat &&
      [HalfFloatType, UnsignedByteType].includes(t.texture.type) &&
      !t.scissorTest,
    'expected default render target or 1–4 matching 2D RGBA targets without stencil or scissor; depthTexture requires a single-sample camera',
  );
  requireValue(
    t.samples === 0 || t.samples === 1 || t.samples === 4,
    'expected samples = 0, 1 or 4',
  );
  requireValue(
    t.viewport.x === 0 &&
      t.viewport.y === 0 &&
      t.viewport.z === t.width &&
      t.viewport.w === t.height &&
      t.width > 0 &&
      t.height > 0,
    'only full, non-empty targets are supported',
  );
}

export function validateMesh(o, m, id) {
  if (m.isRawShaderMaterial)
    requireValue(!m.glslVersion, 'RawShaderMaterial requires GLSL ES 1.00 attributes and varyings');
  requireValue(
    !o.isSkinnedMesh && !o.morphTargetInfluences?.length,
    'shader skinning and morph targets are unsupported',
  );
  if (m.onBeforeCompile && m.onBeforeCompile !== Material.prototype.onBeforeCompile)
    requireValue(
      false,
      m.type + ' ' + (m.name || '#' + m.id) + ' on ' + (o.name || '#' + o.id) +
        ' (target ' + id + '): onBeforeCompile is unsupported. Use ShaderMaterial with explicit GLSL.',
    );
}

export function programFlags(m, target, mixed, samples, side = m.side) {
  if (m.blending !== NormalBlending && m.blending !== AdditiveBlending && m.blending !== NoBlending)
    requireValue(false, 'unsupported material blending ' + m.blending);
  if (m.isMeshBasicMaterial) {
    requireValue(
      !m.envMap || m.reflectivity === 0,
      'per-material envMap is not sampled. Use scene.environment on a standard material.',
    );
    requireValue(
      !m.aoMap || m.aoMapIntensity === 0,
      'aoMap is not sampled on a basic target. Bake AO into the color map.',
    );
  }
  // Bits 11–13 encode the three.js comparison. Zero retains LessEqual
  // for older command streams. Include the comparison in both cache keys.
  const comparison = m.depthTest ? m.depthFunc : LessEqualDepth;
  if (!Number.isInteger(comparison) || comparison < NeverDepth || comparison > NotEqualDepth)
    requireValue(false, 'invalid depthFunc ' + comparison + ' (use a three.js depth constant)');
  return (
    ((comparison ^ LessEqualDepth) << 11) |
    (mixed && samples === 1 ? 1 << 14 : 0) |
    (m.alphaToCoverage && samples === 4 ? 1 << 15 : 0) |
    side |
    (!target || target.depthBuffer ? 4 : 0) |
    (m.depthWrite && m.depthTest ? 8 : 0) |
    (m.depthTest ? 16 : 0) |
    (m.transparent && m.blending === NormalBlending ? 32 : 0) |
    (m.blending === AdditiveBlending ? 256 : 0) |
    (m.colorWrite === false ? 512 : 0) |
    (m.premultipliedAlpha ? 1024 : 0) |
    (mixed ? 128 : 0)
  );
}
