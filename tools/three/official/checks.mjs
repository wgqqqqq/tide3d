import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

export const variantCases = {
  webgl_postprocessing_unreal_bloom: ['threshold', 'tint', 'neutral'],
  webgl_materials_physical_transmission: ['rough', 'thick', 'dispersion'],
  webgl_animation_keyframes: ['clear', 'haze', 'wind', 'noao'],
};
export const variationsFor = (id) => variantCases[id] ?? [];

// Draw counters alone cannot detect a second camera clearing the first.
// At tick 12 the r188 image has >8k colored pixels per world quadrant
// outside the five 128px HUD rectangles, and >8k red pixels in each HUD.
// Leave headroom for sampling, blending and edge coverage differences.
export async function checkSpriteImage(page, file) {
  const counts = await page.evaluate(async (png) => {
    const image = new Image();
    image.src = 'data:image/png;base64,' + png;
    await image.decode();
    const { width, height } = image;
    if (width !== 768 || height !== 512) throw Error('Unexpected sprite capture size');
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(image, 0, 0);
    const pixels = ctx.getImageData(0, 0, width, height).data;
    const world = [0, 0, 0, 0];
    const hud = [0, 0, 0, 0, 0];
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const quadrant = Number(x >= 384) + 2 * Number(y >= 256);
        const center = x >= 320 && x < 448 && y >= 192 && y < 320;
        const corner = (x < 128 || x >= 640) && (y < 128 || y >= 384);
        const i = 4 * (width * y + x);
        const r = pixels[i],
          g = pixels[i + 1],
          b = pixels[i + 2];
        if (corner || center) {
          if (r >= 180 && g <= 45 && b <= 45) hud[center ? 4 : quadrant]++;
        } else if (g > 40 && g - Math.min(r, b) >= 12) world[quadrant]++;
      }
    }
    return { world, hud };
  }, readFileSync(file).toString('base64'));
  counts.pass = Math.min(...counts.world) >= 4000 && Math.min(...counts.hud) >= 6000;
  return counts;
}

export const effectFor = (id) =>
  ({
    webgl_shadowmap_pointlight: 'castShadow',
    webgl_clipping: 'localClippingEnabled',
    webgpu_skinning_instancing: 'gaussianBlur',
    webgl_materials_normalmap: 'normalMap',
    webgl_points_sprites: 'map',
    webgl_materials_envmaps_hdr: 'envMapIntensity',
    webgl_materials_physical_clearcoat: 'clearcoat',
    webgl_postprocessing_unreal_bloom: 'strength',
    webgl_materials_physical_transmission: 'transmission',
  })[id];
// Never promote an unloaded sky, lone light or a fullscreen quad to a pass.
export function checkMaterial(id, f) {
  if (id === 'webgl_animation_skinning_ik')
    assert.ok(
      f.skinned >= 3 && f.joint && f.mapCount >= 30 && f.reflective,
      'Missing posed character or reflection',
    );
  if (id === 'webgl_animation_keyframes')
    assert.ok(
      f.animated && f.vertices >= 190000 && f.mapCount >= 60,
      'Missing city animation or model',
    );
  if (id === 'webgl_instancing_performance')
    assert.ok(f.count === 1000 && f.normals === 1, 'Missing instanced normals');
  if (id === 'webgl_clipping')
    assert.ok(f.clipping && f.localPlanes === 1, 'Missing local clipping plane');
  if (id === 'webgl_instancing_dynamic')
    assert.ok(f.count === 10000 && f.mapCount === 1, 'Missing dynamic tiles or texture');
  if (id === 'webgl_buffergeometry_drawrange')
    assert.ok(
      f.lines > 0 && f.lines < 10000 && f.points === 500,
      'Missing active line or point range',
    );
  if (id === 'webgl_geometry_terrain_raycast')
    assert.ok(f.marker && f.vertices >= 65536 && f.mapCount, 'Missing terrain or cursor');
  if (id === 'webgl_tsl_instancing')
    assert.ok(f.count === 1000 && f.vertices === 505, 'Missing instanced model');
  if (id === 'webgpu_materials_basic') assert.equal(f.reflective, 500, 'Missing cube reflection');
  if (id === 'webgpu_compute_particles')
    assert.ok(f.particles === 200000 && f.dispatches >= 12, 'Missing particles or update calls');
  if (id === 'webgpu_skinning_instancing')
    assert.ok(f.count === 30 && f.skinned === 1 && f.animated, 'Missing skinned instances');
  if (id === 'webgpu_tsl_earth')
    assert.ok(f.meshes === 2 && f.vertices >= 8400, 'Missing atmosphere or planet');
  if (id === 'webgpu_performance_renderbundle')
    assert.ok(f.meshes === 4001 && f.count === 10, 'Missing bundles or instances');
  if (id === 'webgl_materials_normalmap')
    assert.ok(
      f.baseNormals === 1 && f.mapCount === 1 && f.targets > 0 && f.vertices > 1000,
      'Missing mapped geometry or composer',
    );
  if (id === 'webgl_materials_texture_filters')
    assert.ok(
      f.mapCount === 2 && f.passes === 2 && f.meshes === 4,
      'Expected two textured split views',
    );
  if (id === 'webgl_shadowmap_pointlight')
    assert.ok(
      f.casters === 2 && f.receivers === 3,
      'Expected both point lights and three receivers',
    );
  if (id === 'webgl_sprites')
    assert.ok(
      f.sprites === 205 && f.spriteMaps === 205 && f.passes === 2,
      'Expected a 200-sprite scene and 5 HUD sprites',
    );
  if (id === 'webgl_points_sprites')
    assert.ok(f.points === 50000 && f.pointMaps === 5, 'Expected 5 mapped snow layers');
  if (id === 'webgpu_lights_dynamic')
    assert.ok(
      f.pointLights === 2 && f.meshes === 104,
      'Missing moving point lights or ring meshes',
    );
  if (id === 'webgpu_rtt')
    assert.ok(
      f.targets === 1 && f.meshes === 1 && f.rotationX > 0,
      'Missing rotating offscreen scene',
    );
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
