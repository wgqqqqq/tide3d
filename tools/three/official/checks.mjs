import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// PNG byte length depends on compression. Flat-shaded motion can have a
// full silhouette with very few bytes. Check the visible color range instead.
export function checkPixels(rgba) {
  const low = [255, 255, 255],
    high = [0, 0, 0];
  for (let i = 0; i < rgba.length; i += 4) {
    for (let c = 0; c < 3; c++) {
      low[c] = Math.min(low[c], rgba[i + c]);
      high[c] = Math.max(high[c], rgba[i + c]);
    }
  }
  return high.some((v, i) => v - low[i] > 2);
}

export const variantCases = {
  webgl_postprocessing_unreal_bloom: ['threshold', 'tint', 'neutral'],
  webgl_materials_physical_transmission: ['rough', 'thick', 'dispersion'],
  webgl_animation_keyframes: ['clear', 'haze', 'wind', 'noao'],
  webgl_lights_physical: ['flat', 'brighter'],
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
    webgl_loader_gltf_iridescence: 'iridescence',
    webgl_loader_gltf_sheen: 'sheen',
    webgl_loader_gltf_anisotropy: 'anisotropy',
    webgl_loader_gltf_dispersion: 'dispersion',
    webgpu_loader_gltf_transmission: 'transmission',
    webgpu_materials_transmission: 'transmission',
    webgpu_shadowmap: 'lightShadows',
    webgl_tsl_clearcoat: 'clearcoat',
    webgl_postprocessing_dof: 'bokeh',
    webgpu_postprocessing_ssr_mirror: 'ssr',
    webgpu_loader_gltf_sheen: 'sheen',
    webgpu_loader_gltf_iridescence: 'iridescence',
    webgpu_loader_gltf_anisotropy: 'anisotropy',
    webgl_shadowmap_pointlight: 'castShadow',
    webgl_lights_physical: 'castShadow',
    webgl_lights_spotlights: 'lightShadows',
    webgl_tsl_shadowmap: 'lightShadows',
    webgl_postprocessing: 'stylize',
    webgl_postprocessing_afterimage: 'persistence',
    webgl_postprocessing_sobel: 'sobel',
    webgl_loader_gltf_transmission: 'transmission',
    webgl_materials_cubemap_refraction: 'reflectivity',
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
  if (f.samples && f.transmissionBatches)
    assert.equal(
      f.transmissionLayers,
      Math.min(8, f.transmissionBatches),
      'Incorrect refraction budget',
    );
  if (f.samples && id === 'webgpu_postprocessing_ssr_mirror') {
    assert.equal(f.reflectionPath, 'camera-reprojection');
    assert.equal(f.motionDraws, 0, 'A static world must not redraw motion');
    assert.equal(f.motionFallback, false);
    assert.equal(f.reflectionFilter, 'spatial-edge');
    assert.equal(f.targets, 3, 'Expected normal, reflectance and color cameras');
    assert.equal(f.filterTargets, 6, 'Expected rays, four radiance levels and composite before AA');
  }
  const lobe = ['sheen', 'iridescence', 'anisotropy', 'dispersion'].indexOf(id.split('_').at(-1));
  if (id.includes('loader_gltf_') && lobe >= 0)
    assert.ok(f.lobes[lobe] && f.env && f.visible, 'Missing visible glTF extension or lighting');
  if (id === 'webgpu_loader_gltf_transmission')
    assert.ok(f.transmissive >= 2 && f.env, 'Missing overlapping glass');
  if (id === 'webgpu_materials_transmission')
    assert.ok(f.transmissive && f.visible, 'Missing glass');
  if (id === 'webgpu_shadowmap') assert.ok(f.meshes >= 6 && f.visible, 'Missing shadow scene');
  if (id === 'webgpu_tsl_angular_slicing') assert.ok(f.meshes >= 4 && f.env, 'Missing cut surface');
  if (id === 'webgpu_postprocessing_direct')
    assert.equal(f.meshes, 100, 'Missing animated surfaces');
  if (id === 'webgl_tsl_clearcoat')
    assert.ok(f.meshes === 5 && f.env, 'Missing node material showcase');
  if (id === 'webgl_shader') assert.ok(f.shaderTime > 0 && f.meshes === 1, 'Missing time input');
  if (id === 'webgl_postprocessing_dof')
    assert.ok(f.targets && f.meshes === 1764, 'Missing depth-of-field field');
  if (id === 'webgpu_postprocessing_ssr_mirror')
    assert.ok(f.targets >= 2 && f.meshes >= 7 && f.env, 'Missing scene or reflection prepass');
  if (id === 'webgl_buffergeometry_indexed')
    assert.ok(f.meshes === 1 && f.vertices === 121, 'Missing grid attributes');
  if (id === 'webgl_buffergeometry_lines_indexed') assert.ok(f.lines > 0, 'No line segments');
  if (id === 'webgl_buffergeometry_lines')
    assert.ok(f.morph?.[0] > 0 && f.pose, 'Missing line morph');
  if (id === 'webgl_geometry_colors')
    assert.ok(f.meshes === 9 && f.mapCount === 3, 'Missing colors or contact maps');
  if (id === 'webgl_materials_envmaps')
    assert.ok(f.probeFaces === 6 && f.reflective === 1, 'Missing reflection');
  if (id === 'webgl_materials_cubemap_refraction')
    assert.ok(
      f.probeFaces === 6 && f.reflective === 3 && f.vertices >= 150000,
      'Missing refractors',
    );
  if (id === 'webgl_lights_physical')
    assert.ok(
      f.casters === 1 && f.mapCount === 5 && f.bumpMaps >= 2,
      'Missing bulb or surface maps',
    );
  if (id === 'webgl_lights_spotlights') assert.equal(f.spots, 3, 'Expected three spotlights');
  if (id === 'webgl_tsl_shadowmap')
    assert.ok(f.spots && f.receivers && f.meshes === 6, 'Missing shadow scene');
  if (id === 'webgl_tsl_skinning')
    assert.ok(f.skinned && f.joint && f.animated, 'Missing animation');
  if (id === 'webgl_buffergeometry_rawshader')
    assert.ok(f.vertices === 600 && f.raw === 1, 'Missing custom vertices');
  if (id === 'webgl_loader_gltf_transmission') {
    assert.ok(f.transmissive >= 2 && f.env && f.background, 'Missing overlapping glass or HDR');
    if (f.contexts.includes('webgpu') || f.contexts.includes('Metal'))
      assert.ok(f.transmissionBatches >= 2, 'Missing second refraction batch');
  }
  if (id === 'webgl_postprocessing')
    assert.ok(f.targets && f.meshes === 100, 'Missing screen effect scene');
  if (id === 'webgl_postprocessing_afterimage')
    assert.ok(f.targets && f.normals === 1, 'Missing temporal input');
  if (id === 'webgl_postprocessing_sobel')
    assert.ok(f.targets && f.vertices === 8481, 'Missing knot');
  if (id === 'webgl_shaders_sky')
    assert.ok(f.reflective === 1 && f.meshes === 2, 'Missing atmosphere or mirror');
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
  if (id === 'webgl_materials_physical_transmission')
    assert.ok(
      f.glass === 1 && f.background && f.reflective === 1,
      'Missing transmission mask or environment',
    );
}
