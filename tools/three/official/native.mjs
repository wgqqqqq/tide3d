import {
  helmet,
  modelRevision,
  helmetHash,
  revision as rev,
  git as upstream,
  sha,
  pageSource,
  root,
  cases,
} from './assets.mjs';
import { bundleGame } from '../native/game-bundle.mjs';
import { spawnSync } from 'node:child_process';
import { readFileSync as read, writeFileSync as write, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { png } from '../../compare/frame-metrics.mjs';
import assert from 'node:assert/strict';

const dir = dirname(fileURLToPath(import.meta.url)),
  output = join(root, 'macos');
const git = (path) => upstream('examples/' + path);
const prefix = 'https://raw.githubusercontent.com/KhronosGroup/glTF-Sample-Assets/main/Models/';
import { checkMaterial, effectFor } from './checks.mjs';
const faces = (dir, suffix) =>
  ['px', 'nx', 'py', 'ny', 'pz', 'nz'].map((k) => 'textures/cube/' + dir + '/' + k + '.' + suffix);
const pisa = faces('pisaHDR', 'hdr');
const catalog = {
  geometry_cube: ['textures/crate.gif'],
  instancing_raycast: [],
  interactive_cubes: [],
  interactive_cubes_ortho: [],
  loader_gltf: ['textures/equirectangular/royal_esplanade_2k.hdr.jpg'],
  animation_skinning_blending: ['models/gltf/Soldier.glb'],
  lights_spotlight: [
    'textures/disturb.jpg',
    'textures/colors.png',
    'textures/uv_grid_opengl.jpg',
    'models/ply/binary/Lucy100k.ply',
  ],
  rtt: [],
  materials_envmaps_hdr: [...pisa, ...faces('pisa', 'png')],
  materials_physical_clearcoat: [
    ...pisa,
    'textures/carbon/Carbon.png',
    'textures/carbon/Carbon_Normal.png',
    'textures/water/Water_1_M_Normal.jpg',
    'textures/golfball.jpg',
    'textures/pbr/Scratched_gold/Scratched_gold_01_1K_Normal.png',
  ],
  postprocessing_unreal_bloom: ['models/gltf/PrimaryIonDrive.glb'],
  materials_physical_transmission: ['textures/equirectangular/royal_esplanade_2k.hdr.jpg'],
  materials_normalmap: [
    'Map-COL.jpg',
    'Map-SPEC.jpg',
    'Infinite-Level_02_Tangent_SmoothUV.jpg',
    'LeePerrySmith.glb',
  ].map((file) => 'models/gltf/LeePerrySmith/' + file),
  materials_texture_filters: ['textures/758px-Canestra_di_frutta_(Caravaggio).jpg'],
  shadowmap_pointlight: [],
  sprites: [0, 1, 2].map((i) => 'textures/sprite' + i + '.png'),
  points_sprites: [1, 2, 3, 4, 5].map((i) => 'textures/sprites/snowflake' + i + '.png'),
  webgpu_rtt: ['textures/uv_grid_opengl.jpg'],
  webgpu_lights_dynamic: [],
};
const exampleId = (k) => (k.startsWith('webgpu_') ? k : 'webgl_' + k);
const names = process.argv.slice(2);
assert.deepEqual(Object.keys(catalog).map(exampleId), cases);
for (const n of names)
  assert.ok(Object.hasOwn(catalog, n) || cases.includes(n), 'Unknown example ' + n);
mkdirSync(output, { recursive: true });
for (const [name, paths] of Object.entries(catalog)) {
  const id = exampleId(name);
  if (names.length && !names.includes(name) && !names.includes(id)) continue;
  const scratch = join(root, 'native-work', id);
  rmSync(scratch, { recursive: true, force: true });
  mkdirSync(scratch, { recursive: true });
  rmSync(join(output, id + '.off.png'), { force: true });
  rmSync(join(output, id + '.action.png'), { force: true });
  rmSync(join(output, id + '.png'), { force: true });
  const { html, sourceHash, lines } = pageSource(id, false);
  const source = html.match(/<script type="module">([\s\S]*?)<\/script>/)[1];
  const entry = join(scratch, id + '.js');
  write(entry, source);
  const report = {
    id,
    status: 'blocked',
    api: 'blocked',
    visual: 'unknown',
    interaction: 'unknown',
    revision: rev,
    sourceHash,
    lines,
    changedLines: 0,
    effect: effectFor(id),
    host: 'macos',
    size: [768, 512],
    adapters: 'QuickJS + Metal；固定时钟与随机数；模块映射；资源随包；Stats 和 GUI 不绘制',
    stage: 'bundle',
  };
  try {
    const onDemand = name.endsWith('transmission'),
      bloom = /unreal_bloom|normalmap/.test(name);
    if (bloom) report.adapters += '；Tide3D 后处理模块';
    if (id.startsWith('webgpu_')) report.adapters += '；WebGPU 子集与参数控件映射';
    const dom = /clearcoat|texture_filters|shadowmap_pointlight|webgpu_rtt/.test(name);
    if (dom) report.adapters += '；Canvas2D 与 DOM 事件宿主';
    const resources = Object.fromEntries(paths.map((p) => [p, git(p)]));
    const hdr = name === 'loader_gltf';
    if (hdr) {
      const glb = helmet();
      Object.assign(report, { modelRevision, helmetHash });
      resources[prefix + 'model-index.json'] = Buffer.from(
        JSON.stringify([
          { name: 'DamagedHelmet', variants: { 'glTF-Binary': 'DamagedHelmet.glb' } },
        ]),
      );
      resources[prefix + 'DamagedHelmet/glTF-Binary/DamagedHelmet.glb'] = glb;
      report.adapters += '；Khronos 清单缩至固定头盔；本地 JPEG、XML 和 Canvas2D 解码 HDR';
    }
    report.resources = Object.fromEntries(Object.entries(resources).map(([k, v]) => [k, sha(v)]));
    const files = Object.fromEntries(
      [...html.matchAll(/<script id="([^"]+)" type="x-shader[^"]*">([\s\S]*?)<\/script>/g)].map(
        ([, id, text]) => [id, text],
      ),
    );
    if (html.includes('id="container"')) files.container = '';
    const actions = {
      1: { capture: 'start' },
      12: { capture: 'hero' },
      13: { pointer: [384, 256] },
      14: { capture: 'input', done: true },
    };
    if (name.startsWith('interactive') || /rtt|sprites|texture_filters/.test(name))
      actions[13].pointer = [485, 185];
    if (name === 'interactive_cubes') actions[13].pointer = [515, 290];
    if (name === 'geometry_cube') actions[13] = { resize: [640, 400] };
    if (
      hdr ||
      name === 'lights_spotlight' ||
      name === 'shadowmap_pointlight' ||
      name === 'webgpu_lights_dynamic' ||
      onDemand ||
      bloom ||
      pisa.every((p) => paths.includes(p))
    )
      actions[13] = { orbit: true };
    if (name === 'animation_skinning_blending') {
      actions[13] = { command: 'from walk to idle' };
      actions[14].done = false;
      actions[104] = { capture: 'blend', done: true };
    }
    const entries = Object.entries(resources);
    const plugin = {
      name: 'official',
      setup(api) {
        api.onResolve({ filter: /^official:inputs$/ }, () => ({
          path: 'index',
          namespace: 'inputs',
        }));
        api.onLoad({ namespace: 'inputs', filter: /.*/ }, () => ({
          contents:
            (bloom
              ? 'export { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";'
              : 'export const EffectComposer = undefined;') +
            entries.map((_, i) => 'import a' + i + ' from "binary:' + i + '";').join('\n') +
            'export const effect=' +
            JSON.stringify(report.effect) +
            ',onDemand=' +
            onDemand +
            ',bloom=' +
            bloom +
            ',assets={' +
            entries.map(([k], i) => JSON.stringify(k) + ':a' + i).join(',') +
            '},checkRay=' +
            JSON.stringify(name.startsWith('interactive') || name === 'instancing_raycast') +
            ',files=' +
            JSON.stringify(files) +
            ',actions=' +
            JSON.stringify(actions) +
            ',markup=' +
            JSON.stringify(hdr || onDemand || dom ? html : '') +
            ';',
        }));
        api.onResolve({ filter: /^binary:/ }, ({ path }) => ({
          path: path.slice(7),
          namespace: 'resource',
        }));
        api.onLoad({ namespace: 'resource', filter: /.*/ }, ({ path }) => ({
          contents: entries[Number(path)][1],
          loader: 'binary',
        }));
        api.onResolve(
          {
            filter:
              /^three\/addons\/(?:libs\/(?:stats\.module|lil-gui\.module\.min)|inspector\/Inspector)\.js$/,
          },
          () => ({ path: join(dir, 'native/panel.js') }),
        );
        api.onResolve({ filter: /^three\/addons\/lighting\/DynamicLighting\.js$/ }, () => ({
          path: join(dir, '../../../packages/three/webgpu.js'),
        }));
        api.onResolve(
          {
            filter:
              /^three\/addons\/(controls\/OrbitControls|loaders\/(UltraHDRLoader|PLYLoader)|shaders\/(BleachBypassShader|ColorCorrectionShader))\.js$/,
          },
          ({ path }) => ({ namespace: 'addon', path: 'jsm/' + path.slice(13) }),
        );
        api.onLoad({ namespace: 'addon', filter: /.*/ }, ({ path }) => ({ contents: git(path) }));
      },
    };
    const { bundle, buildId } = await bundleGame(entry, {
      before: [join(dir, 'native/host.js')],
      plugins: [plugin],
    });
    report.buildId = buildId;
    const file = join(scratch, 'play.js');
    write(file, bundle);
    report.stage = 'runtime';
    const res = spawnSync('target/release/tide-view', [file], {
      encoding: 'utf8',
      env: {
        ...process.env,
        TIDE_VIEW_SIZE: '768x512',
        TIDE_VIEW_SURFACE_REPLAY: '1',
        TIDE_VIEW_RECORD: scratch,
      },
      timeout: 30000,
    });
    write(join(scratch, 'stderr'), res.stderr || '');
    if (res.status !== 0) throw Error(res.stderr || String(res.error));
    const get = (tag) => JSON.parse(read(join(scratch, tag + '.json')));
    const hero = get('hero');
    assert.equal(hero.backend, 'Metal');
    assert.ok(hero.surface);
    assert.deepEqual(hero.size, [768, 512]);
    const actionTag = name === 'animation_skinning_blending' ? 'blend' : 'input';
    const action = get(actionTag).state.evidence;
    const { evidence: frame, requests, errors, ...extra } = hero.state;
    assert.deepEqual(frame.contexts, [hero.backend]);
    assert.equal(frame.tick, 12);
    assert.equal(action.tick, name === 'animation_skinning_blending' ? 104 : 14);
    Object.assign(report, {
      stage: 'capture',
      backend: 'Metal',
      surface: hero.surface,
      draws: hero.draws,
      instances: hero.instances,
      offscreenFrames: hero.offscreenFrames,
      evidence: frame,
      action,
      requests,
      errors,
      ...extra,
    });
    let hit = id.includes('interactive_cubes')
      ? action.highlight !== frame.highlight &&
        action.highlight >= 0 &&
        action.pick === action.highlight
      : id.endsWith('instancing_raycast')
        ? action.colors > frame.colors &&
          action.pick >= 0 &&
          action.pickedColor != null &&
          action.pickedColor !== 0xffffff
        : id.endsWith('blending')
          ? action.weights?.some((w, i) => w > 0 && w !== frame.weights[i]) &&
            action.joint?.some((v, i) => v !== frame.joint?.[i])
          : id.endsWith('geometry_cube')
            ? action.width === 640 &&
              action.height === 400 &&
              action.aspect === 1.6 &&
              action.rotationX !== frame.rotationX
            : action.camera !== frame.camera &&
              (!id.endsWith('spotlight') || action.spotX !== frame.spotX);
    if (id === 'webgl_sprites') hit = action.spriteAngle !== frame.spriteAngle;
    if (id === 'webgpu_rtt')
      hit = action.rotationX > frame.rotationX && action.pointer?.[0] === 485;
    if (/pointlight|lights_dynamic/.test(id)) hit &&= action.lightX !== frame.lightX;
    report.interaction = hit ? 'pass' : 'unknown';
    checkMaterial(id, frame);
    if (hdr) assert.ok(frame.meshes && frame.env && frame.background, 'GLB or environment missing');
    if (id.endsWith('blending')) assert.ok(frame.skinned > 0, 'No skinned mesh');
    if (id.endsWith('spotlight'))
      assert.ok(frame.vertices > 1000 && frame.spots > 0, 'No loaded model or spotlight');
    if (id === 'webgl_rtt')
      assert.ok(
        frame.targets > 0 && frame.passes === 3,
        'Expected offscreen and two screen passes',
      );
    if (id.includes('interactive_cubes')) {
      assert.equal(frame.meshes, 2000);
      assert.equal(frame.instances, frame.visible);
      assert.equal(frame.instances + frame.culled, 2000);
    }
    const image = png(read(join(scratch, 'hero.rgba')), 768, 512);
    assert.ok(image.length > 5000, 'Suspected empty frame');
    if (report.effect) {
      assert.equal(get('off').state.frame, frame.tick);
      write(join(output, id + '.off.png'), png(read(join(scratch, 'off.rgba')), 768, 512));
    }
    const [actionWidth, actionHeight] = get(actionTag).size;
    write(
      join(output, id + '.action.png'),
      png(read(join(scratch, actionTag + '.rgba')), actionWidth, actionHeight),
    );
    write(join(output, id + '.png'), image);
    report.status = 'partial';
    report.api = name === 'rtt' ? 'partial' : 'pass';
    report.visual = 'unknown';
    report.note =
      name === 'rtt' ? '三次渲染，辅助方向光以远处恒定光近似' : '已截取 Metal 第 12 帧，画面待比对';
    console.log(id, hero.draws, hero.instances, frame.meshes, report.interaction);
  } catch (e) {
    const details = String(e.message)
      .replaceAll(scratch + '/', '')
      .replaceAll('\\n', '\n');
    report.errors = [details.slice(0, 1400)];
    report.note = details.split('\n').find((x) => x.includes('Error')) || details.slice(0, 160);
    console.log(id, report.stage, report.note.slice(0, 200));
  }
  write(join(output, id + '.json'), JSON.stringify(report, null, 2) + '\n');
}
