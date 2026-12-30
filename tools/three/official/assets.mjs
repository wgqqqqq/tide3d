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
// These are new measurements. Keep the historical 32 immutable for trends.
export const secondBatch = {
  webgl_buffergeometry_indexed: ['索引网格', '核对顶点颜色、双面和旋转后的索引三角形。', 'motion'],
  webgl_buffergeometry_lines_indexed: [
    '索引雪花',
    '核对索引线段的顶点颜色与父节点旋转。',
    'motion',
  ],
  webgl_buffergeometry_lines: ['线条形变', '核对曲线随时间旋转和形变权重变化。', 'motion'],
  webgl_geometry_colors: ['顶点色与线框', '检查三个多面体、线框和接触阴影随指针移动。', 'mouse'],
  webgl_materials_envmaps: ['环境映射', '核对镜面球的反射朝向和背景。', 'orbit'],
  webgl_materials_cubemap_refraction: [
    '立方体折射',
    '检查三座雕像的折射率、反射权重和视差。',
    'mouse',
  ],
  webgl_lights_physical: ['物理灯泡', '对照灯泡高度、光强衰减与反射。', 'orbit'],
  webgl_lights_spotlights: ['动态聚光灯组', '核对三盏灯的锥角、颜色、辅助线与相机。', 'orbit'],
  webgl_tsl_shadowmap: ['TSL 程序化阴影', '核对材质图案、投影和接收面。', 'orbit'],
  webgl_tsl_skinning: ['TSL 骨骼动画', '检查模型、动画关节与线性色调映射。', 'pose'],
  webgl_postprocessing: ['网点与色差', '检查旋转、网点屏幕坐标及 RGB 偏移。', 'motion'],
  webgl_postprocessing_afterimage: ['时间残影', '检查旋转后的轮廓和衰减轨迹。', 'motion'],
  webgl_postprocessing_sobel: ['Sobel 边缘', '检查灰度转换与卷积边缘。', 'orbit'],
  webgl_shaders_sky: ['天空与镜面球', '检查太阳、云层与动态捕获的反射。', 'orbit'],
  webgl_buffergeometry_rawshader: [
    '原始着色器',
    '核对归一化顶点色、自定义变换、透明度与时间参数。',
    'motion',
  ],
  webgl_loader_gltf_transmission: ['多层玻璃器皿', '检查 GLB 多层透射、环境与光照。', 'orbit'],
};
export const actionFor = (id) => secondBatch[id]?.[2];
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
    ...Object.keys(secondBatch),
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
      id.startsWith('webgl_tsl_') ||
      id === 'webgl_shaders_sky' ||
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
    if (/postprocessing|normalmap/.test(id)) {
      const redirects = Object.fromEntries(
        [
          'EffectComposer',
          'RenderPass',
          'AfterimagePass',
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
