import { execFileSync } from 'node:child_process';
import { readFileSync as read, mkdirSync, writeFileSync as write, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';

export const revision = '9f75186752b0f456519e854f49f326e368bfa956';
export const root = resolve(process.env.OFFICIAL_OUT || 'target/official');
export const sha = (buffer) => createHash('sha256').update(buffer).digest('hex');
export const git = (file) =>
  execFileSync(
    'git',
    ['-C', resolve(process.env.THREE_DIR || '../three.js'), 'show', revision + ':' + file],
    { maxBuffer: 64 << 20 },
  );
export const cases = [
  'geometry_cube',
  'instancing_raycast',
  'interactive_cubes',
  'interactive_cubes_ortho',
  'loader_gltf',
  'animation_skinning_blending',
  'lights_spotlight',
  'rtt',
  'materials_envmaps_hdr',
  'materials_physical_clearcoat',
  'postprocessing_unreal_bloom',
  'materials_physical_transmission',
  'instancing_performance',
  'animation_skinning_ik',
  'animation_keyframes',
  'materials_normalmap',
  'materials_texture_filters',
  'shadowmap_pointlight',
  'sprites',
  'clipping',
  'buffergeometry_drawrange',
  'instancing_dynamic',
  'points_sprites',
  'geometry_terrain_raycast',
  'tsl_instancing',
]
  .map((x) => 'webgl_' + x)
  .concat(
    'webgpu_materials_basic',
    'webgpu_rtt',
    'webgpu_lights_dynamic',
    'webgpu_compute_particles',
    'webgpu_skinning_instancing',
    'webgpu_tsl_earth',
    'webgpu_performance_renderbundle',
  );
export const modelRevision = JSON.parse(read('tools/khronos.json')).revision;
export const helmetHash = 'a1e3b04de97b11de564ce6e53b95f02954a297f0008183ac63a4f5974f6b32d8';
export function helmet() {
  const file = root + '/assets/DamagedHelmet.glb';
  const bytes = existsSync(file)
    ? read(file)
    : execFileSync(
        'curl',
        [
          '-fsSL',
          '--max-time',
          '45',
          'https://raw.githubusercontent.com/KhronosGroup/glTF-Sample-Assets/' +
            modelRevision +
            '/Models/DamagedHelmet/glTF-Binary/DamagedHelmet.glb',
        ],
        { maxBuffer: 8 << 20 },
      );
  assert.equal(sha(bytes), helmetHash, 'Unexpected Khronos model. Check or clear ' + file);
  if (!existsSync(file)) {
    mkdirSync(root + '/assets', { recursive: true });
    write(file, bytes);
  }
  return bytes;
}
export function pageSource(id, web) {
  assert.ok(cases.includes(id));
  const source = git('examples/' + id + '.html').toString();
  const moduleBody = (html) => html.match(/<script type="module">([\s\S]*?)<\/script>/)[1];
  let html = web
    ? source.replace(/"\.\.\/build\/three\.(?:module|webgpu)\.js"/g, '"../sdk/index.js"')
    : source;
  if (web) {
    assert.notEqual(html, source);
    if (
      id.startsWith('webgpu_') ||
      id === 'webgl_tsl_instancing' ||
      id === 'webgl_animation_keyframes'
    ) {
      html = html.replace(/(<script type="importmap">)([\s\S]*?)(<\/script>)/, (_, a, s, b) => {
        const map = JSON.parse(s);
        Object.assign(map.imports, {
          'three/webgpu': '../sdk/webgpu.js',
          'three/tsl': '../sdk/webgpu.js',
          'three/addons/objects/Sky.js': '../sdk/daylight.js',
          'three/addons/inspector/Inspector.js': './official-panel.js',
          'three/addons/tsl/display/GaussianBlurNode.js': '../sdk/webgpu.js',
          'three/addons/tsl/WebGLNodesHandler.js': '../sdk/webgpu.js',
          'three/addons/lighting/DynamicLighting.js': '../sdk/webgpu.js',
        });
        return a + JSON.stringify(map) + b;
      });
    }
    if (/unreal_bloom|normalmap/.test(id)) {
      const redirects = Object.fromEntries(
        [
          'EffectComposer',
          'RenderPass',
          'ShaderPass',
          'FXAAPass',
          'UnrealBloomPass',
          'OutputPass',
        ].map((pass) => ['three/addons/postprocessing/' + pass + '.js', '../engine/composer.js']),
      );
      redirects['@tide3d/three'] = '../sdk/index.js';
      html = html.replace(/(<script type="importmap">)([\s\S]*?)(<\/script>)/, (_, a, s, b) => {
        const map = JSON.parse(s);
        Object.assign(map.imports, redirects);
        return a + JSON.stringify(map) + b;
      });
    }
  }
  assert.equal(moduleBody(html), moduleBody(source));
  return {
    html,
    sourceHash: sha(moduleBody(source)),
    lines: moduleBody(source).trim().split('\n').length,
  };
}
