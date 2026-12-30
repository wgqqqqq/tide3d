import { experiments, embedExperiments } from './experiments.mjs';
import { readFileSync as read, writeFileSync as write, existsSync, mkdirSync } from 'node:fs';
import assert from 'node:assert/strict';
import { isDeepStrictEqual as same } from 'node:util';
import { launch } from '../../compare/browser.mjs';
import { frameDiff } from '../reference/capture-run.mjs';
import {
  root,
  revision,
  cases,
  secondBatch,
  thirdBatch,
  actionFor,
  git,
  pageSource,
  sha,
} from './assets.mjs';
import { checkSpriteImage, effectFor, variationsFor } from './checks.mjs';
// Only compare frozen scene bodies at the same resolution and revision.
const baseline = JSON.parse(
  read(new URL('../../../docs/rendering-44b/official.json', import.meta.url)),
);
assert.equal(baseline.revision, revision);
assert.deepEqual(baseline.size, [768, 512]);
const prior = new Map(baseline.rows.map((x) => [x.id, x]));
// Keep the previous cohort intact while allowing new cases after it.
assert.equal(prior.size, baseline.rows.length, 'Duplicate reference in baseline');
for (const { rank, id } of baseline.rows)
  assert.equal(cases[rank - 1], id, 'Official example changed rank or disappeared: ' + id);
// Pixel coordinates of stable inspection windows on the 768x512 main image.
const focuses = {
  webgl_loader_gltf_iridescence: { 薄膜: [270, 120, 498, 332] },
  webgl_loader_gltf_sheen: { 织物: [220, 125, 540, 345] },
  webgl_loader_gltf_anisotropy: { 拉丝: [282, 98, 483, 356] },
  webgl_loader_gltf_dispersion: { 折射: [208, 96, 560, 416] },
  webgpu_tsl_angular_slicing: { 切面: [248, 119, 520, 390] },
  webgl_postprocessing_dof: { 焦点: [264, 136, 504, 376] },
  webgpu_postprocessing_ssr_mirror: { 地面反射: [210, 345, 566, 473] },
  webgl_lights_physical: { 木地板: [180, 292, 614, 466] },
  webgl_loader_gltf_transmission: { 玻璃器皿: [216, 146, 560, 381] },
  webgl_tsl_shadowmap: { 投影: [284, 218, 510, 358] },
  webgl_shaders_sky: { 镜面球: [300, 216, 468, 373] },
  webgl_postprocessing_afterimage: { 轮廓: [262, 134, 508, 385] },
  webgl_animation_keyframes: {
    天空: [0, 0, 205, 100],
    建筑: [260, 155, 480, 375],
  },
  webgl_materials_physical_transmission: { 玻璃: [247, 119, 521, 393] },
  webgl_materials_texture_filters: { 纹理边缘: [0, 352, 768, 402] },
  webgl_shadowmap_pointlight: { 投影区域: [190, 134, 579, 354] },
  webgl_materials_physical_clearcoat: { 漆面: [152, 85, 609, 421] },
  webgl_buffergeometry_drawrange: { 线段: [280, 150, 488, 358] },
  webgl_instancing_performance: { 法线: [280, 150, 488, 358] },
  webgpu_compute_particles: { 圆形边缘: [292, 352, 476, 508] },
  webgpu_tsl_earth: { 昼夜交界: [248, 128, 520, 384] },
};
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
    'WebGL 离屏渲染',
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
    '核对折射方向、粗糙度和遮罩。关闭透射时保留遮罩，动态标记另由 GPU 专测验证。',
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
  ...Object.entries({ ...secondBatch, ...thirdBatch }).map(([id, [label, goal]]) => [
    id,
    label,
    goal,
  ]),
];
// Cases are a sparse subset of the fixed priority list, not its first N entries.
const added = {
  webgl_instancing_performance: [
    '实例法线',
    '核对 1,000 个实例的视空间法线和轨道相机。',
    '不比较 GUI 切换、FPS 或内存。',
  ],
  webgl_animation_skinning_ik: [
    '骨骼逆向运动学',
    '核对关节姿态、镜球、手柄与相机拖动。',
    '原生打包时展开 Draco。动态镜球采用 64² × 6 CPU 探针，不含透明层、阴影和自定义 Shader。未拖动 IK 手柄。',
  ],
  webgl_animation_keyframes: [
    '东京关键帧',
    '核对建筑正反面、UV1 遮蔽、环境、动画和相机。',
    '原生打包时展开 Draco。GPU 大气和光照使用同一模型。晴空、气溶胶和云层移动仅改变天空，保持环境快照。噪声滤波近似。',
  ],
  webgl_clipping: [
    '局部裁剪',
    '检查裁剪后的网格、投影和关闭裁剪后的恢复。',
    '额外 GPU 测试覆盖全局裁剪。本图使用局部平面。',
  ],
  webgl_buffergeometry_drawrange: [
    '动态连线',
    '检查活动范围内的 500 个点和逐帧变化的连线数量。',
    '单像素实线使用原生 LineList。细线采样图案和边缘仍有差异。',
  ],
  webgl_instancing_dynamic: [
    '动态实例',
    '核对 10,000 个方块、首个实例的变换和贴图。',
    '室内探针使用线性 HDR 与 GGX 预滤波。固定帧未覆盖 3 秒后的定时过渡。',
  ],
  webgl_geometry_terrain_raycast: [
    '地形拾取',
    '核对高程、地表纹理和指针命中位置。',
    '只覆盖指定拾取动作。',
  ],
  webgl_tsl_instancing: [
    'TSL 实例',
    '检查 1,000 个模型的颜色、变换和观察方向。',
    'WebGLNodesHandler 入口使用 Tide3D 节点翻译器。只覆盖可翻译的表达式。',
  ],
  webgpu_materials_basic: [
    '立方体反射',
    '核对立方体天空与 500 个反射球的方向。',
    '天空和镜面直接采样同一立方体。核对镜面轮廓、远处高频细节与接缝。',
  ],
  webgpu_compute_particles: [
    'GPU 粒子',
    '核对 20 万个粒子、两次指针命中和两步重力更新。',
    '同索引 vec3 存储节点合并为 GPU 调度。4× MSAA 下圆形边缘使用 Alpha 到覆盖，细看重叠处。',
  ],
  webgpu_skinning_instancing: [
    '实例蒙皮与景深',
    '检查 30 个实例、逐帧关节姿态、材质振荡和深度模糊开关。',
    '共用一套骨骼，离屏颜色的 Alpha 存储视距。关闭效果时直接绘制相机画面。',
  ],
  webgpu_tsl_earth: [
    'TSL 地球',
    '比较昼夜边界、凹凸高光、云层和大气边缘。',
    '本例使用自定义逐片元表达式，仅验证直接光照。Standard 和 Phong 表面节点的阴影另做专项对照。',
  ],
  webgpu_performance_renderbundle: [
    '绘制指令组',
    '核对 4,001 个网格与实例的画面。',
    '保留 BundleGroup 的遍历和失效标记，按常规绘制提交，未实现 GPU 指令复用。',
  ],
};
const details = {
  ...added,
  ...secondBatch,
  ...thirdBatch,
  webgl_materials_normalmap: [
    '法线与后处理',
    '核对法线贴图开关前后的明暗变化，保留场景、漂白旁路、颜色校正、输出和 FXAA 五个环节。',
  ],
  webgl_materials_texture_filters: [
    '纹理过滤',
    '核对左右两次裁剪绘制、近处纹理和远处地板的 Mip 过滤。',
  ],
  webgl_shadowmap_pointlight: [
    '双点光阴影',
    '核对两盏移动点光、镂空球和三件受影物体，关闭两盏灯的阴影观察遮挡响应。',
  ],
  webgl_sprites: ['精灵与 HUD', '核对场景中的 200 个精灵、正交叠加的 5 个精灵以及旋转响应。'],
  webgl_points_sprites: ['点精灵', '核对五层共 50,000 个点、雪花纹理和指针移动后的镜头变化。'],
  webgpu_rtt: ['WebGPU 离屏渲染', '核对旋转立方体的离屏纹理、全屏四边形和指针驱动的饱和度与色相。'],
  webgpu_lights_dynamic: ['动态灯光', '从两盏点光增加至 16 盏，检查灯数、位置与相机响应。'],
};
const hints = {
  webgl_loader_gltf_iridescence: '比较灯罩边缘、薄膜色偏和透过的背景。薄膜干涉按 RGB 近似。',
  webgl_loader_gltf_sheen: '检查布面轮廓和掠射高光。关闭光泽时保留相同环境。',
  webgl_loader_gltf_anisotropy: '对比拉丝高光方向。缺少可用切线时回退到导数。',
  webgl_loader_gltf_dispersion:
    '同一 HDR 背景，比较各棱镜色散。超过八个独立折射层时远处批次共享背景。',
  webgpu_loader_gltf_transmission: '对照 WebGPU 原版透明物体、透射叠层和半透明轮廓。',
  webgpu_materials_transmission: '对照透射遮罩与背面。按批次折射，交叉表面无法逐像素排序。',
  webgpu_shadowmap: '核对接收位置的节点偏移与阴影边缘。',
  webgpu_tsl_angular_slicing: '比较角度裁切、背面颜色与投影轮廓。',
  webgpu_postprocessing_direct: '在材质光照后执行输出表达式。单独对照 100 个动态对象的下一姿态。',
  webgl_tsl_clearcoat: '节点清漆与底层法线独立，检查两层高光。',
  webgl_shader: '固定时钟推进 time。原始全屏着色器与宿主的颜色空间转换分别执行。',
  webgl_postprocessing_dof: '1,764 个球体。41 点散景，FP16 深度与原版深度编码不同。',
  webgpu_postprocessing_ssr_mirror:
    '本例只有镜头移动。检查相机重投影与零物体运动绘制。独立移动、转动与遮挡由反射专项覆盖。边缘抗锯齿为空间近似。',
  webgpu_loader_gltf_sheen: '与 #50 同模型，基准切换到原版 WebGPU。',
  webgpu_loader_gltf_iridescence: '与 #49 同模型，基准切换到原版 WebGPU。',
  webgpu_loader_gltf_anisotropy: '与 #51 同模型，基准切换到原版 WebGPU。',
  webgl_buffergeometry_indexed: '对照索引三角形和颜色插值，主图用 4× MSAA。',
  webgl_buffergeometry_lines_indexed: '按索引组装线段，检查旋转后的交点。未覆盖宽线或虚线。',
  webgl_buffergeometry_lines: '按位置形变权重更新折线，对照旋转后的形态。未测法线形变。',
  webgl_geometry_colors: '对照平面着色、顶点色与叠加的线框。阴影来自原例的程序化纹理。',
  webgl_materials_envmaps: '对照文件立方图与反射球。未遍历全部 GUI 选项。',
  webgl_materials_cubemap_refraction:
    '关闭效果时反射率归零，保留原背景。折射率与反射权重量化到 8 位。',
  webgl_lights_spotlights: '三盏灯独立投影。保留辅助线，对照当前姿态，未覆盖完整补间周期。',
  webgl_tsl_skinning: '核对蒙皮关节与颜色输出。仅覆盖本例使用的节点组合。',
  webgl_shaders_sky: '对照相同太阳位置和云层。球体捕获只含天空，未覆盖混合几何环境。',
  webgl_lights_physical: '动态点光源采用平方衰减。关闭投影时保留光源与半球光。',
  webgl_postprocessing_afterimage: '关闭效果仅禁用残影，保留相同姿态与输出变换。',
  webgl_postprocessing: '关闭网点和色差，保留输出变换。',
  webgl_postprocessing_sobel: '关闭效果按原例直接绘制场景。',
  webgl_loader_gltf_transmission:
    '原生打包时展开 Draco。本例两批透射，按深度从远到近合成。注意玻璃轮廓与内部高光，未做逐像素深度剥离。',
  webgl_tsl_shadowmap: 'WebGL 节点兼容路径，阴影不代表任意节点图。',
  webgl_buffergeometry_rawshader: '顶点色、矩阵和时间的受限着色器路径，不覆盖任意 WebGL 状态。',
  ...Object.fromEntries(Object.entries(added).map(([id, v]) => [id, v[2]])),
  webgl_loader_gltf: '模型固定为 DamagedHelmet。留意天空和头盔金属高光。',
  webgl_animation_skinning_blending: '原生端通过命令触发混合。',
  webgl_lights_spotlight: '支持单张聚光投影纹理，本例只请求一盏聚光灯投影。',
  webgl_rtt: '一个离屏场景和两次屏幕绘制。次方向光按方向向量计算。',
  webgl_materials_envmaps_hdr:
    '立方体直接取样。粗糙反射使用 GGX 预滤波，核对高亮边缘与粗糙度过渡。',
  webgl_materials_physical_clearcoat: '底层与清漆法线独立采样。两项清漆标量量化到 8 位。',
  webgl_postprocessing_unreal_bloom:
    '五级 HDR 模糊。在同一帧分别切换亮度阈值、分层染色、Neutral 色调映射和关闭泛光。',
  webgl_materials_physical_transmission:
    'HDR Mip 折射与一次背面捕获。色散与厚度 5 的无色散图对照。本例单批透射，多批见 #48。',
  webgl_materials_normalmap: '后处理使用 Tide3D 模块。FXAA 为近似实现。',
  webgl_materials_texture_filters:
    '自动 Mip 生成和缩小过滤存在后端差异。画面对照仅覆盖本例的纹理、采样器与视角。',
  webgl_shadowmap_pointlight:
    '两盏点光共用 12 层预算，每盏六面，PCF 为近似。换序、熄灭、接缝和回收另做 GPU 专测。',
  webgl_sprites: '按对象排序并合成透明层。对照覆盖本例的中心、缩放和材质组合。',
  webgl_points_sprites: '点精灵通过面向相机的四边形绘制，边缘覆盖和加色混合可能有差异。',
  webgpu_rtt: '支持本例用到的纹理、uniform、饱和度和色相等 TSL 子集。Inspector 为参数代理。',
  webgpu_lights_dynamic:
    'DynamicLighting 支持 64 盏无阴影点光。调用原例的加灯命令 14 次。Inspector 为参数代理，未测编译次数。',
};
const approximate = new Set(['webgl_rtt', ...Object.keys(details)]);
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

const focusAreas = {
  '高级 PBR': [9, 10, 12, 49, 50, 51, 58, 62, 63, 64],
  透明与折射: [12, 38, 48, 49, 51, 52, 53, 54, 63, 64],
  可编程材质: [25, 31, 41, 42, 47, 55, 56, 57, 58, 59],
  屏幕空间与后处理: [11, 16, 30, 43, 44, 45, 60, 61],
};
const hosts = ['three', 'web', 'macos'];
const rows = [];
assert.deepEqual(
  select.filter((id) => cases.includes(id)),
  cases,
);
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
      newEntry: !!rank && !prior.has(id),
      batch: thirdBatch[id] ? 3 : secondBatch[id] ? 2 : rank ? 1 : undefined,
      areas: rank ? Object.keys(focusAreas).filter((k) => focusAreas[k].includes(rank)) : undefined,
      addedIn39: !!added[id],
      group: id.startsWith('webgl_') ? 'WebGL' : id.startsWith('webgpu_') ? 'WebGPU' : '其他',
      label: details[id]?.[0] ?? priority[rank - 1]?.[1],
      goal: details[id]?.[1] ?? priority[rank - 1]?.[2],
      hint: hints[id],
      tags: Object.entries(checks)
        .filter(([, re]) => re.test(html))
        .map(([k]) => k),
    });
  }
assert.equal(rows.length, 622);
assert.equal(new Set(rows.map((x) => x.id)).size, 622);
assert.equal(rows.filter((x) => x.rank).length, cases.length);
rows.sort((a, b) => (a.rank || 999) - (b.rank || 999));
const file = (id, host) => root + '/' + host + '/' + id;
function record(id, host) {
  const path = file(id, host);
  if (!existsSync(path + '.json'))
    return {
      host,
      status: 'unknown',
      api: 'unknown',
      visual: 'unknown',
      interaction: 'unknown',
    };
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
    primaryPngHash: status === 'partial' ? sha(read(path + '.png')) : undefined,
    sourceHash,
    lines,
    changedLines: raw.changedLines,
    adapters,
    effect: raw.effect,
    variants: raw.variants,
    surface: raw.surface,
    captureMode: raw.captureMode,
    offscreenFrames: raw.offscreenFrames,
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
// QuickJS can serialize a running sum such as 14 × 0.01 as 0.14 while
// Chrome writes 0.13999999999999999. Keep all discrete fields exact.
const matched = (a, b, keys) =>
  keys.every((k) => {
    if (a?.[k] == null || b?.[k] == null) return false;
    if (k === 'rotationX' || k === 'spriteAngle') return Math.abs(a[k] - b[k]) <= 1e-12;
    return same(a[k], b[k]);
  });
function interactionKeys(id) {
  if (actionFor(id) === 'time') return ['shaderTime'];
  if (thirdBatch[id] && id.includes('loader_gltf')) return ['lobes', 'meshes', 'transmissive'];
  if (actionFor(id) === 'motion')
    return id === 'webgl_buffergeometry_lines' ? ['pose', 'morph'] : ['pose'];
  if (actionFor(id) === 'pose') return ['joint', 'skinned'];
  if (id === 'webgl_lights_physical') return ['casters', 'lightState'];
  if (id === 'webgl_lights_spotlights') return ['spots', 'spotState'];
  if (id === 'webgl_loader_gltf_transmission') return ['transmissive', 'meshes'];
  if (actionFor(id)) return ['meshes', 'reflective'];
  if (id === 'webgl_geometry_terrain_raycast') return ['marker'];
  if (id === 'webgl_animation_skinning_ik') return ['joint', 'skinned'];
  if (id === 'webgl_animation_keyframes') return ['animated', 'mapCount'];
  if (id === 'webgl_clipping') return ['localPlanes', 'clipping'];
  if (id === 'webgl_buffergeometry_drawrange') return ['lines', 'points'];
  if (id === 'webgl_instancing_dynamic') return ['count', 'firstInstance'];
  if (id === 'webgl_instancing_performance' || id === 'webgl_tsl_instancing') return ['count'];
  if (id === 'webgpu_compute_particles') return ['pointer', 'particles'];
  if (id === 'webgpu_skinning_instancing') return ['count', 'joint'];
  if (id === 'webgpu_materials_basic') return ['reflective'];
  if (id === 'webgpu_performance_renderbundle') return ['meshes', 'count'];
  if (id.endsWith('raycast')) return ['pick', 'pickedColor'];
  if (id.includes('interactive_cubes')) return ['pick', 'highlight'];
  if (id.endsWith('blending')) return ['weights', 'joint'];
  if (id === 'webgl_rtt') return ['passes', 'targets'];
  if (id === 'webgpu_rtt') return ['rotationX', 'pointer', 'targets'];
  if (id === 'webgl_shadowmap_pointlight' || id === 'webgpu_lights_dynamic')
    return id === 'webgpu_lights_dynamic'
      ? ['pointLights', 'lightState']
      : ['pointLights', 'lightX'];
  if (id === 'webgl_sprites') return ['sprites', 'spriteAngle'];
  if (id === 'webgl_points_sprites') return ['points', 'pointMaps'];
  if (id === 'webgl_materials_texture_filters') return ['passes', 'mapCount'];
  return [];
}
const browser = await launch();
try {
  const page = await browser.newPage();
  for (const row of rows.filter((r) => cases.includes(r.id))) {
    const { id } = row;
    const names = variationsFor(id);
    row.focus = focuses[id];
    const results = (row.results = hosts.map((h) => record(id, h)));
    for (const x of results) {
      if (x.status === 'partial' && id === 'webgl_sprites') {
        x.spritePixels = await checkSpriteImage(page, file(id, x.host) + '.png');
        if (!x.spritePixels.pass) {
          x.status = x.visual = 'blocked';
          x.note = '场景精灵或正交 HUD 的可见像素不足';
        }
      }
      if (x.status !== 'partial' || !effectFor(id)) continue;
      assert.equal(x.effect, effectFor(id), 'Missing effect test, rerun ' + id + ' on ' + x.host);
      const path = file(id, x.host);
      x.effectDiff = await frameDiff(page, path + '.png', path + '.off.png', 768, 512);
      if (!x.effectDiff.pixelsOver2) {
        x.status = x.visual = 'blocked';
        x.note = '关闭效果后没有可测的像素响应';
      }
    }
    const [ref, web, metal] = results;
    const previous = prior.get(id);
    if (previous)
      assert.equal(
        previous.sourceHash,
        pageSource(id, false).sourceHash,
        'Scene has changed since the baseline: ' + id,
      );
    // A fresh reference can move by a few pixels. Report same-host changes
    // separately so a delta vs stock cannot be mistaken for an engine change.
    if (previous && process.env.OFFICIAL_PREVIOUS) {
      for (const x of results) {
        if (x.status !== 'partial') continue;
        const archived = process.env.OFFICIAL_PREVIOUS + '/' + x.host + '/' + id;
        const old = JSON.parse(read(archived + '.json'));
        assert.equal(old.host, x.host);
        assert.equal(old.id, id);
        assert.equal(old.revision, revision);
        assert.equal(old.sourceHash, previous.sourceHash);
        assert.ok(matched(x.evidence, old.evidence, sharedView), 'Archive camera mismatch: ' + id);
        const before = archived + '.png';
        const hash = sha(read(before));
        // Do not silently mix an older replay with the reference statistics.
        const expected = previous.results.find((y) => y.host === x.host);
        assert.equal(
          hash,
          expected.primaryPngHash,
          'Archive PNG does not match the baseline: ' + id + ' ' + x.host,
        );
        x.replay = {
          primaryPngHash: hash,
          changedPixels:
            hash === x.primaryPngHash
              ? 0
              : (await frameDiff(page, before, file(id, x.host) + '.png', 768, 512)).changedPixels,
        };
      }
    }
    if (names.length && results.every((x) => x.status === 'partial' && x.variants)) {
      row.variantDiff = {};
      for (const name of names) {
        for (const x of results) {
          assert.deepEqual(
            x.variants[name],
            ref.variants[name],
            id + ' ' + x.host + ' ' + name + ' parameters',
          );
          assert.equal(x.variants[name].tick, x.evidence.tick);
          const path = file(id, x.host);
          const response = await frameDiff(
            page,
            path + (name === 'dispersion' ? '.thick.png' : '.png'),
            path + '.' + name + '.png',
            768,
            512,
          );
          assert.ok(response.pixelsOver2 > 0, 'No visible response in ' + x.host + ' ' + name);
          (x.responses ??= {})[name] = response;
        }
      }
    }
    const actionKeys = [...sharedView, ...interactionKeys(id)];
    const diff = (a, b, suffix = '') =>
      frameDiff(
        page,
        file(id, a.host) + suffix + '.png',
        file(id, b.host) + suffix + '.png',
        768,
        512,
      );
    for (const x of results.slice(1)) {
      if (x.api === 'pass' && (approximate.has(id) || x.effect)) x.api = 'partial';
    }
    // Only pair screenshots from successful captures with matching camera and clock.
    // Keep Web/Metal evidence even if the upstream implementation is unavailable.
    for (const x of results)
      if (
        x.interaction === 'pass' &&
        x.status === 'partial' &&
        (row.batch >= 2 || added[id] || id.startsWith('webgpu_'))
      )
        x.actionCaptured = existsSync(file(id, x.host) + '.action.png');
    if (web.status === 'partial' && metal.status === 'partial') {
      if (matched(web.evidence, metal.evidence, sharedView)) {
        row.tideDiff = await diff(web, metal);
        if (row.variantDiff)
          for (const k of names) row.variantDiff[k] = await diff(web, metal, '.' + k);
        if (web.effectDiff && metal.effectDiff) row.tideOffDiff = await diff(web, metal, '.off');
      }
      if (
        web.actionCaptured &&
        metal.actionCaptured &&
        matched(web.action, metal.action, actionKeys)
      )
        row.tideActionDiff = await diff(web, metal, '.action');
    }
    if (ref.api !== 'pass' || ref.status === 'blocked') continue;
    ref.visual = 'pass';
    ref.status = ref.interaction === 'pass' ? 'pass' : 'partial';
    for (const x of results.slice(1)) {
      if (x.status !== 'partial') continue;
      const frame = matched(ref.evidence, x.evidence, sharedView);
      x.sameAction = matched(ref.action, x.action, actionKeys);
      if (id === 'webgpu_compute_particles' && x.actionCaptured) {
        x.hitDiff = await frameDiff(
          page,
          file(id, x.host) + '.png',
          file(id, x.host) + '.action.png',
          768,
          512,
        );
        if (!x.hitDiff.pixelsOver2) x.sameAction = false;
      }
      if (x.sameAction && ref.actionCaptured && x.actionCaptured)
        x.actionDiff = await diff(ref, x, '.action');
      if (x.interaction === 'pass' && (!x.sameAction || ref.interaction !== 'pass'))
        x.interaction = 'partial';
      if (!frame) {
        x.note = '未对齐镜头、分辨率或时钟，跳过像素比较';
        continue;
      }
      x.diff = await diff(ref, x);
      if (row.focus) {
        x.regions = {};
        for (const [label, rect] of Object.entries(row.focus))
          x.regions[label] = await frameDiff(
            page,
            file(id, ref.host) + '.png',
            file(id, x.host) + '.png',
            768,
            512,
            rect,
          );
      }
      if (row.variantDiff)
        for (const k of names) (x.variantDiff ??= {})[k] = await diff(ref, x, '.' + k);
      if (ref.effectDiff && x.effectDiff) {
        x.offDiff = await diff(ref, x, '.off');
        // Freeze both the reference frame and its mask for the two builds.
        // A background correction must not stand in for better material response.
        const reference = file(id, ref.host);
        const inMask = (image) => frameDiff(page, reference + '.png', image, 768, 512,
          undefined, reference + '.off.png');
        x.affected = await inMask(file(id,x.host) + '.png');
        if (x.replay) {
          const old = x.replay.changedPixels
            ? await inMask(process.env.OFFICIAL_PREVIOUS + '/' + x.host + '/' + id + '.png')
            : x.affected;
          x.affected.previousMae = old.mae;
        }
      }
      if (previous) {
        const reference = previous.results.find((p) => p.host === x.host);
        const before = reference.diff;
        x.baseline = {
          mae: before.mae,
          pctOver16: before.pctOver16,
          regions: reference.regions,
          delta: +(x.diff.mae - before.mae).toFixed(4),
          ...Object.fromEntries(
            ['actionDiff', 'offDiff']
              .filter((k) => x[k] && reference[k])
              .map((k) => [
                k,
                { mae: reference[k].mae, delta: +(x[k].mae - reference[k].mae).toFixed(4) },
              ]),
          ),
        };
      }
      // Compare decoded RGB before rounding. Chrome and native PNG encoders
      // can produce distinct files for exactly the same pixels.
      x.visual = x.diff.changedPixels === 0 ? 'pass' : 'partial';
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
const comparable = rows.filter((r) => r.results?.slice(1).every((x) => x.baseline));
const summary = hosts.slice(1).map((host, i) => {
  const group = comparable.map((r) => r.results[i + 1]),
    mean = (select) =>
      group.length ? +(group.reduce((s, x) => s + select(x), 0) / group.length).toFixed(4) : null;
  return {
    host,
    count: group.length,
    previous: mean((x) => x.baseline.mae),
    current: mean((x) => x.diff.mae),
    improved: group.filter((x) => x.baseline.delta < 0).length,
    regressed: group.filter((x) => x.baseline.delta > 0).length,
    stable: group.filter((x) => x.baseline.delta === 0).length,
  };
});
const additions = hosts.slice(1).map((host, i) => {
  const group = rows
    .filter((r) => r.newEntry)
    .map((r) => r.results?.[i + 1]?.diff?.mae)
    .filter(Number.isFinite);
  return {
    host,
    count: group.length,
    current: group.length ? +(group.reduce((a, b) => a + b, 0) / group.length).toFixed(4) : null,
  };
});
const data = { revision, baseline: '5369cd5', summary, additions, cases, rows };
// Opt in explicitly. An old local fixture must not appear in a fresh run.
data.experiments = experiments();
mkdirSync(root, { recursive: true });
write(root + '/matrix.json', JSON.stringify(data, null, 2) + '\n');
for (const row of rows)
  for (const r of row.results ?? []) {
    if (r.host !== 'three' && r.replay?.changedPixels)
      r.previousImage = 'data:image/png;base64,' +
        read(process.env.OFFICIAL_PREVIOUS + '/' + r.host + '/' + row.id + '.png').toString('base64');
    if (r.responses)
      for (const name of variationsFor(row.id))
        (r.variantImages ??= {})[name] =
          'data:image/png;base64,' +
          read(file(row.id, r.host) + '.' + name + '.png').toString('base64');
    if (r.actionCaptured)
      r.actionImage =
        'data:image/png;base64,' + read(file(row.id, r.host) + '.action.png').toString('base64');
    if (r.effectDiff)
      r.offImage =
        'data:image/png;base64,' + read(file(row.id, r.host) + '.off.png').toString('base64');
    if (r.evidence && ['partial', 'pass'].includes(r.api))
      r.image = 'data:image/png;base64,' + read(file(row.id, r.host) + '.png').toString('base64');
  }
embedExperiments(data.experiments);
const template = read(new URL('report.html', import.meta.url), 'utf8');
write(
  root + '/index.html',
  template.replace('/*INVENTORY*/ null', () => JSON.stringify(data).replaceAll('<', '\\u003c')),
);
