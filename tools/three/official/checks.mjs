import assert from 'node:assert/strict';
export const effectFor = (id) =>
  ({
    webgl_materials_envmaps_hdr: 'envMapIntensity',
    webgl_materials_physical_clearcoat: 'clearcoat',
    webgl_postprocessing_unreal_bloom: 'strength',
    webgl_materials_physical_transmission: 'transmission',
  })[id];
// Never promote an unloaded sky, lone light or a fullscreen quad to a pass.
export function checkMaterial(id, f) {
  if (id.endsWith('envmaps_hdr'))
    assert.ok(
      f.probeFaces === 6 && f.reflective === 1 && f.visible,
      'HDR faces or reflection missing',
    );
  if (id.endsWith('clearcoat'))
    assert.ok(
      f.probeFaces === 6 && f.physical === 4 && f.baseNormals === 4 && f.clearcoatNormals === 2,
      'Missing layer on clearcoat spheres',
    );
  if (id.endsWith('unreal_bloom'))
    assert.ok(f.animated && f.targets > 0 && f.meshes >= 6, 'No animated world target');
  if (id.endsWith('transmission'))
    assert.ok(
      f.glass === 1 && f.background && f.reflective === 1,
      'Missing transmission mask or environment',
    );
}
