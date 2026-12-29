import { readFileSync as read, writeFileSync as write, existsSync, mkdirSync } from 'node:fs';
import assert from 'node:assert/strict';
import { isDeepStrictEqual as same } from 'node:util';
import { launch } from '../../compare/browser.mjs';
import { frameDiff } from '../reference/capture-run.mjs';
import { root, revision, cases, git, pageSource } from './assets.mjs';
import { effectFor } from './checks.mjs';
const priority = [
  ['webgl_geometry_cube', '纹理立方体', '核对木纹方向、旋转和窗口缩放。'],
  ['webgl_instancing_raycast', '实例拾取', '同一指针应命中相同实例，只有目标颜色变化。'],
  ['webgl_interactive_cubes', '透视拾取', '核对相机视锥、悬停实例和高亮状态。'],
  ['webgl_interactive_cubes_ortho', '正交拾取', '同一场景改正交投影，核对坐标、远近裁剪和命中。'],
  [
    'webgl_loader_gltf',
    '模型和环境光',
    '用可复现的模型清单固定外部输入。要看到头盔、贴图与受光。仅有 HDR 背景不算通过。',
  ],
  [
    'webgl_animation_skinning_blending',
    '骨骼动画混合',
    '比较切换动作前后的权重、骨骼姿态和肢体轮廓。',
  ],
  [
    'webgl_lights_spotlight',
    '聚光灯与阴影',
    '把 PLY 文件加载和聚光阴影分开判定。局部检查投影、阴影方向和移动轨迹。',
  ],
  [
    'webgl_rtt',
    '离屏渲染',
    '核对离屏纹理的方向、颜色、时间变化和切回屏幕后再采样。HTML 内嵌 Shader 需单独记录。',
  ],
  ['webgl_materials_envmaps_hdr', 'HDR 环境反射', '对照环面亮斑和背景方向。关闭反射时应保留天空。'],
  [
    'webgl_materials_physical_clearcoat',
    '双层清漆',
    '观察四个球体的反光和表面细节。关闭清漆后应保留底层法线。',
  ],
  [
    'webgl_postprocessing_unreal_bloom',
    '多尺度泛光',
    '对照发光轮廓向暗部扩散的范围。关闭泛光时保留曝光和色调映射。',
  ],
  [
    'webgl_materials_physical_transmission',
    '玻璃透射与折射',
    '核对透射对环境方向、粗糙度和遮罩的响应。关闭透射时保留遮罩。',
  ],
  ...[
    'webgl_instancing_performance',
    'webgl_animation_skinning_ik',
    'webgl_animation_keyframes',
    'webgl_materials_normalmap',
    'webgl_materials_texture_filters',
    'webgl_shadowmap_pointlight',
    'webgl_sprites',
    'webgl_clipping',
    'webgl_buffergeometry_drawrange',
    'webgl_instancing_dynamic',
    'webgl_points_sprites',
    'webgl_geometry_terrain_raycast',
    'webgl_tsl_instancing',
    'webgpu_materials_basic',
    'webgpu_rtt',
    'webgpu_lights_dynamic',
    'webgpu_compute_particles',
    'webgpu_skinning_instancing',
    'webgpu_tsl_earth',
    'webgpu_performance_renderbundle',
  ].map((x) => [x]),
];
const select = priority.map((x) => x[0]);
const checks = {
  TSL: /['"]three\/tsl['"]/,
  OrbitControls: /\bOrbitControls\b/,
  'lil-gui': /lil-gui\./,
  Stats: /stats\.module/,
  GLTFLoader: /\bGLTFLoader\b/,
  EffectComposer: /\bEffectComposer\b/,
  ShaderMaterial: /\bShaderMaterial\b/,
  UltraHDR: /UltraHDRLoader/,
  PLY: /PLYLoader/,
  WebXR: /\b(?:ARButton|VRButton|XRButton)\b/,
  外部请求: /fetch\(\s*['"]https?:/,
  DRACO: /DRACOLoader/,
};

const hosts = ['three', 'web', 'macos'];
const rows = [];
assert.deepEqual(select.slice(0, cases.length), cases);
const list = JSON.parse(git('examples/files.json'));
for (const [section, names] of Object.entries(list))
  for (const id of names) {
    assert.match(id, /^[a-zA-Z0-9_-]+$/);
    const html = git('examples/' + id + '.html').toString();
    const rank = select.indexOf(id) + 1;
    rows.push({
      id,
      section,
      rank,
      group: id.startsWith('webgl_') ? 'WebGL' : id.startsWith('webgpu_') ? 'WebGPU' : '其他',
      label: priority[rank - 1]?.[1],
      goal: priority[rank - 1]?.[2],
      tags: Object.entries(checks)
        .filter(([, re]) => re.test(html))
        .map(([k]) => k),
    });
  }
assert.equal(rows.length, 622);
assert.equal(new Set(rows.map((x) => x.id)).size, 622);
assert.equal(rows.filter((x) => x.rank).length, 32);
rows.sort((a, b) => (a.rank || 999) - (b.rank || 999));
const file = (id, host) => root + '/' + host + '/' + id;
function record(id, host) {
  const path = file(id, host);
  if (!existsSync(path + '.json'))
    return { host, status: 'unknown', api: 'unknown', visual: 'unknown', interaction: 'unknown' };
  const raw = JSON.parse(read(path + '.json'));
  const { sourceHash, lines } = pageSource(id, false);
  for (const [key, value] of Object.entries({
    revision,
    id,
    host,
    sourceHash,
    lines,
    changedLines: 0,
  }))
    assert.equal(raw[key], value, id + ' ' + host + ' ' + key);
  const { api, interaction, adapters, note, evidence, action } = raw;
  const status = ['pass', 'partial'].includes(api) ? 'partial' : 'blocked';
  if (status === 'partial')
    assert.ok(existsSync(path + '.png') && evidence, 'Missing image for ' + path);
  return {
    host,
    sourceHash,
    lines,
    adapters,
    effect: raw.effect,
    note,
    status,
    api,
    interaction,
    evidence,
    action,
    visual: 'unknown',
  };
}
const sharedView = ['camera', 'viewMatrix', 'projectionMatrix', 'width', 'height', 'tick'];
const matched = (a, b, keys) => keys.every((k) => a?.[k] != null && same(a[k], b?.[k]));
function interactionKeys(id) {
  if (id.endsWith('raycast')) return ['pick', 'pickedColor'];
  if (id.includes('interactive_cubes')) return ['pick', 'highlight'];
  if (id.endsWith('blending')) return ['weights', 'joint'];
  if (id.endsWith('rtt')) return ['passes', 'targets'];
  return [];
}
const browser = await launch();
try {
  const page = await browser.newPage();
  for (const row of rows.slice(0, cases.length)) {
    const { id } = row;
    const results = (row.results = hosts.map((h) => record(id, h)));
    for (const x of results) {
      if (x.status !== 'partial' || !effectFor(id)) continue;
      assert.equal(x.effect, effectFor(id), 'Missing effect test, rerun ' + id + ' on ' + x.host);
      const path = file(id, x.host);
      x.effectDiff = await frameDiff(page, path + '.png', path + '.off.png', 768, 512);
      if (!x.effectDiff.pixelsOver2) {
        x.status = x.visual = 'blocked';
        x.note = '关闭效果后没有可测的像素响应';
      }
    }
    const ref = results[0];
    if (ref.api !== 'pass' || ref.status === 'blocked') continue;
    ref.visual = 'pass';
    ref.status = ref.interaction === 'pass' ? 'pass' : 'partial';
    for (const x of results.slice(1)) {
      if (x.status !== 'partial') continue;
      if (id.endsWith('rtt') || x.effect) x.api = 'partial';
      const frame = matched(ref.evidence, x.evidence, sharedView);
      x.sameAction = matched(ref.action, x.action, [...sharedView, ...interactionKeys(id)]);
      if (x.interaction === 'pass' && (!x.sameAction || ref.interaction !== 'pass'))
        x.interaction = 'partial';
      if (!frame) {
        x.note = '未对齐镜头、分辨率或时钟，跳过像素比较';
        continue;
      }
      x.diff = await frameDiff(
        page,
        file(id, 'three') + '.png',
        file(id, x.host) + '.png',
        768,
        512,
      );
      // Exact equality is sufficient only for this captured frame.
      x.visual = x.diff.mae === 0 ? 'pass' : 'partial';
      if (
        x.api === 'pass' &&
        x.visual === 'pass' &&
        x.interaction === 'pass' &&
        !x.evidence.warnings?.length
      )
        x.status = 'pass';
    }
    console.log(id, ...results.map((r) => [r.api, r.interaction, r.diff?.mae ?? '-'].join('/')));
  }
} finally {
  await browser.close();
}
const data = { revision, rows };
mkdirSync(root, { recursive: true });
write(root + '/matrix.json', JSON.stringify(data, null, 2) + '\n');
for (const row of rows)
  for (const r of row.results ?? []) {
    if (r.effectDiff)
      r.offImage =
        'data:image/png;base64,' + read(file(row.id, r.host) + '.off.png').toString('base64');
    if (r.evidence && ['partial', 'pass'].includes(r.api))
      r.image = 'data:image/png;base64,' + read(file(row.id, r.host) + '.png').toString('base64');
  }
const template = read(new URL('report.html', import.meta.url), 'utf8');
write(
  root + '/index.html',
  template.replace('/*INVENTORY*/ null', () => JSON.stringify(data).replaceAll('<', '\\u003c')),
);
