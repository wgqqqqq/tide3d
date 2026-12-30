import { readFileSync as read, writeFileSync as write, mkdirSync, rmSync } from 'node:fs';
import assert from 'node:assert/strict';
import { launch } from '../../compare/browser.mjs';
import {
  revision,
  git,
  sha,
  root,
  helmet,
  helmetHash,
  modelRevision,
  cases,
  actionFor,
  pageSource,
} from './assets.mjs';
import { checkPixels, checkMaterial, effectFor, variationsFor } from './checks.mjs';
import { clock, observe } from './probe.mjs';

const cache = new Map();
function local(path) {
  if (!/^\/(build|examples|sdk)\/[a-zA-Z0-9_().\/-]+$/.test(path) || path.includes('..'))
    throw Error('Unrecognized path: ' + path);
  if (!cache.has(path))
    cache.set(
      path,
      path.startsWith('/sdk/') ? read('target/tide3d-three/' + path.slice(5)) : git(path.slice(1)),
    );
  return cache.get(path);
}
const types = {
  js: 'text/javascript',
  css: 'text/css',
  jpg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  wasm: 'application/wasm',
  json: 'application/json',
  glb: 'model/gltf-binary',
};
const khronos = 'https://raw.githubusercontent.com/KhronosGroup/glTF-Sample-Assets/main/Models/';
const origin = 'http://127.0.0.1';
async function run(browser, id, host) {
  const web = host === 'web',
    dir = root + '/' + host;
  mkdirSync(dir, { recursive: true });
  const { html, sourceHash, lines } = pageSource(id, web);
  const path = '/examples/' + id + '.html',
    file = dir + '/' + id;
  rmSync(file + '.action.png', { force: true });
  rmSync(file + '.off.png', { force: true });
  rmSync(file + '.png', { force: true });
  const page = await browser.newPage({
    viewport: { width: 768, height: 512 },
    deviceScaleFactor: 1,
  });
  const errors = [],
    requests = new Set();
  const fault = (e) => errors.push(String(e?.message ?? e).slice(0, 520));
  page.on('pageerror', fault);
  page.on('console', (m) => {
    if (m.type() === 'error' || /validation error|device lost/i.test(m.text())) fault(m.text());
  });
  await page.route('**/*', async (route) => {
    const url = route.request().url(),
      u = new URL(url);
    const headers = { 'Access-Control-Allow-Origin': '*' };
    try {
      if (u.origin === origin && u.pathname === path)
        return route.fulfill({ contentType: 'text/html; charset=utf-8', body: html });
      if (u.pathname === '/favicon.ico') return route.fulfill({ status: 204 });
      let body;
      if (url === khronos + 'model-index.json')
        body = JSON.stringify([
          { name: 'DamagedHelmet', variants: { 'glTF-Binary': 'DamagedHelmet.glb' } },
        ]);
      else if (url === khronos + 'DamagedHelmet/glTF-Binary/DamagedHelmet.glb') body = helmet();
      else if (
        web &&
        u.origin === origin &&
        /^\/engine\/(composer|effects|bloom-glsl)\.js$/.test(u.pathname)
      )
        body = read('packages' + u.pathname);
      else if (u.origin === origin && u.pathname === '/examples/official-panel.js')
        body = read('tools/three/official/native/panel.js');
      else if (u.origin === origin) body = local(u.pathname);
      else throw Error('External resource not pinned: ' + url);
      requests.add(u.pathname);
      return route.fulfill({
        body,
        headers,
        contentType: types[u.pathname.split('.').at(-1)] || 'application/octet-stream',
      });
    } catch (e) {
      fault(e);
      return route.abort();
    }
  });
  const report = {
    id,
    host,
    revision,
    sourceHash,
    lines,
    changedLines: 0,
    effect: effectFor(id),
    adapters: [
      web ? '替换 three 模块映射' : '原版页面',
      ...(web && /postprocessing|normalmap/.test(id) ? ['映射 Tide3D 后处理模块'] : []),
      ...(web && id.startsWith('webgpu_') ? ['映射 WebGPU 子集与参数控件'] : []),
      ...(id.endsWith('loader_gltf') ? ['固定模型列表和 DamagedHelmet GLB'] : []),
    ].join(' · '),
    ...(id.endsWith('loader_gltf') ? { modelRevision, helmetHash } : {}),
    browser: browser.version(),
    size: [768, 512],
    status: 'blocked',
    api: 'unknown',
    visual: 'unknown',
    interaction: 'unknown',
  };
  try {
    await page.addInitScript(clock);
    await page.addInitScript('window.checkPixels = ' + checkPixels.toString());
    await page.goto(origin + path, { waitUntil: 'networkidle', timeout: 18000 });
    if (errors.length) throw Error(errors[0]);
    await page.evaluate(observe, {
      web,
      effect: report.effect,
      bloom: /postprocessing|normalmap/.test(id),
      onDemand: id === 'webgl_materials_physical_transmission',
      checkRay: /interactive_cubes|instancing_raycast/.test(id),
    });
    if (id === 'webgl_materials_physical_transmission')
      await page.waitForFunction(() => document.querySelector('canvas[width="768"]'), null, {
        polling: 50,
        timeout: 12000,
      });
    else
      await page.waitForFunction(() => window.pending() > 0, null, { polling: 50, timeout: 15000 });
    if (id.endsWith('loader_gltf') || id === 'webgl_loader_gltf_transmission')
      await page.waitForFunction(() => window.modelReady(), null, { polling: 50, timeout: 16000 });
    const frame = await page.evaluate(() => window.sample(12));
    report.evidence = frame;
    await page.waitForTimeout(100);
    if (errors.length) throw Error(errors[0]);
    assert.equal(frame.tick, 12);
    assert.deepEqual([frame.width, frame.height], report.size);
    assert.ok(frame.contexts.includes(web || id.startsWith('webgpu_') ? 'webgpu' : 'webgl2'));
    if (web) assert.ok(!frame.contexts.includes('webgl2'));
    if (id.endsWith('loader_gltf'))
      assert.ok(
        frame.visible && frame.env && frame.background && frame.mapCount,
        'GLB or environment missing',
      );
    checkMaterial(id, frame);
    if (id.endsWith('geometry_cube')) assert.equal(frame.mapCount, 1, 'Crate texture missing');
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
      if (web) {
        assert.equal(frame.instances, frame.visible);
        assert.equal(frame.instances + frame.culled, 2000);
      }
    }
    await page.addStyleTag({
      content:
        'body > :not(canvas):not(:has(canvas)) {visibility:hidden!important} body canvas {visibility:hidden!important} body canvas[width="768"][height="512"] {visibility:visible!important} body > :not(:has(canvas[width=\"768\"][height=\"512\"])):not(canvas),.lil-gui, #info {display:none!important}',
    });
    // OrbitControls uses the parent's CSS height. An inline canvas
    // contributes font descent below the drawing buffer in some hosts.
    if (id === 'webgl_buffergeometry_drawrange')
      await page.addStyleTag({
        content: '#container {height:512px} #container canvas{display:block}',
      });
    const png = await page.screenshot({ path: file + '.png' });
    const visible = await page.evaluate(async (b64) => {
      const img = new Image();
      img.src = 'data:image/png;base64,' + b64;
      await img.decode();
      const canvas = new OffscreenCanvas(img.width, img.height);
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0);
      const pixels = ctx.getImageData(0, 0, img.width, img.height).data;
      return checkPixels(pixels);
    }, png.toString('base64'));
    assert.ok(visible, 'Suspected empty frame');
    if (report.effect) {
      await page.evaluate(() => window.withoutEffect());
      await page.waitForTimeout(90);
      if (errors.length) throw Error(errors[0]);
      await page.screenshot({ path: file + '.off.png' });
    }
    if (variationsFor(id).length) {
      report.variants = {};
      for (const name of variationsFor(id)) {
        const params = await page.evaluate((v) => window.renderVariant(v), name);
        assert.equal(params.tick, frame.tick);
        report.variants[name] = params;
        if (errors.length) throw Error(errors[0]);
        await page.screenshot({ path: file + '.' + name + '.png' });
      }
    }
    report.status = 'partial';
    report.api = 'pass';
    report.note = '主场景已绘制，画面待比对';
    if (id.endsWith('blending')) {
      const clicked = await page.evaluate(() => {
        const b = [...document.querySelectorAll('button')].find((e) =>
          e.textContent.includes('from walk to idle'),
        );
        b?.click();
        return !!b;
      });
      assert.ok(clicked, 'No animation transition button');
      report.action = await page.evaluate(() => window.sample(92));
    } else if (!id.endsWith('geometry_cube')) {
      if (id === 'webgpu_lights_dynamic') await page.evaluate(() => window.addPointLights(14));
      await page.mouse.move(384, 256);
      if (
        actionFor(id) === 'orbit' ||
        /loader_gltf|spotlight|envmaps_hdr|clearcoat|transmission|unreal_bloom|normalmap|shadowmap_pointlight|lights_dynamic|instancing_performance|skinning_ik|keyframes|clipping|drawrange|tsl_instancing|tsl_earth|performance_renderbundle/.test(
          id,
        )
      ) {
        await page.mouse.down();
        await page.mouse.move(440, 280, {
          steps: id === 'webgl_materials_physical_transmission' ? 1 : 3,
        });
        await page.mouse.up();
      }
      // These fixed coordinates hit different objects at tick 14 for the
      // perspective and orthographic views with the pinned seed.
      else if (id.endsWith('interactive_cubes')) await page.mouse.move(515, 290);
      else if (!id.endsWith('instancing_raycast')) await page.mouse.move(485, 185);
      report.action = await page.evaluate(() => window.sample(2));
    } else {
      await page.setViewportSize({ width: 640, height: 400 });
      // A frozen animation clock can defer the browser's resize event.
      await page.evaluate(() => window.dispatchEvent(new Event('resize')));
      report.action = await page.evaluate(() => window.sample(2));
    }
    const a = report.action;
    if (errors.length) throw Error(errors[0]);
    assert.equal(a.tick, id.endsWith('blending') ? 104 : 14);
    if (id.includes('interactive_cubes')) {
      assert.ok(a.highlight >= 0, 'No cube highlighted');
      assert.notEqual(a.highlight, frame.highlight, 'Hover selection did not move');
      assert.equal(a.pick, a.highlight, 'Highlight does not match first ray intersection');
    } else if (id.endsWith('instancing_raycast')) {
      assert.ok(a.colors > frame.colors, 'Instance color buffer did not update');
      assert.ok(a.pick >= 0 && a.pickedColor !== undefined, 'No colored instance hit');
      assert.notEqual(a.pickedColor, 0xffffff, 'Selected instance stayed white');
    } else if (id.endsWith('blending')) {
      assert.ok(
        a.weights?.some((w, i) => w > 0 && w !== frame.weights[i]),
        'Animation weights did not change',
      );
      assert.ok(
        a.joint?.some((v, i) => v !== frame.joint?.[i]),
        'Sampled joint did not move',
      );
    } else if (id.endsWith('geometry_cube')) {
      assert.deepEqual(
        [a.width, a.height, a.aspect],
        [640, 400, 1.6],
        'Canvas or projection did not resize',
      );
      assert.notEqual(a.rotationX, frame.rotationX, 'Cube animation stopped');
    } else {
      if (actionFor(id) === 'motion') {
        assert.ok(frame.pose);
        assert.notDeepEqual(a.pose, frame.pose);
      } else if (actionFor(id) === 'pose') {
        assert.ok(frame.joint);
        assert.notDeepEqual(a.joint, frame.joint);
      } else if (id === 'webgpu_compute_particles') {
        assert.equal(a.pointer?.[0], 485);
        assert.equal(
          a.dispatches - frame.dispatches,
          4,
          'Expected two pointer hits and two updates',
        );
      } else if (id === 'webgl_sprites') assert.notEqual(a.spriteAngle, frame.spriteAngle);
      else if (id === 'webgpu_skinning_instancing')
        assert.notDeepEqual(a.joint, frame.joint, 'Skinned pose did not advance');
      else if (id === 'webgl_geometry_terrain_raycast')
        assert.notDeepEqual(a.marker, frame.marker, 'Terrain hit did not move');
      else if (id === 'webgpu_rtt')
        assert.ok(a.rotationX > frame.rotationX && a.pointer?.[0] === 485);
      else assert.notEqual(a.camera, frame.camera, 'Camera did not react to pointer');
      if (id.endsWith('spotlight')) assert.notEqual(a.spotX, frame.spotX, 'Spotlight did not move');
    }
    if (/pointlight|lights_dynamic/.test(id)) assert.notEqual(a.lightX, frame.lightX);
    if (id === 'webgpu_lights_dynamic') {
      assert.equal(a.pointLights, 16);
      if (web) assert.equal(a.dynamicPoints, 16);
    }
    if (id === 'webgl_instancing_dynamic')
      assert.notDeepEqual(a.firstInstance, frame.firstInstance);
    if (id === 'webgl_buffergeometry_drawrange') assert.notEqual(a.lines, frame.lines);
    if (id === 'webgl_animation_skinning_ik') assert.notDeepEqual(a.joint, frame.joint);
    if (
      actionFor(id) ||
      id.startsWith('webgpu_') ||
      /instancing_performance|skinning_ik|keyframes|clipping|drawrange|instancing_dynamic|terrain_raycast|tsl_instancing/.test(
        id,
      )
    ) {
      await page.waitForTimeout(80);
      await page.screenshot({ path: file + '.action.png' });
    }
    report.interaction = 'pass';
  } catch (e) {
    fault(e);
    report.note = errors[0] || e.message;
    if (report.status === 'blocked') report.api = 'blocked';
    else report.interaction = 'blocked';
  } finally {
    report.errors = [...new Set(errors)].slice(0, 6);
    report.requests = [...requests].sort();
    await page.close();
  }
  write(file + '.json', JSON.stringify(report, null, 2) + '\n');
  console.log(host, id, report.status, report.interaction, report.note.slice(0, 155));
}

assert.equal(sha(local('/sdk/three.core.js')), sha(git('build/three.core.js')));
const filter = process.argv.slice(2);
for (const id of filter) assert.ok(cases.includes(id));
const browser = await launch();
try {
  for (const id of filter.length ? filter : cases)
    for (const h of process.env.OFFICIAL_HOST ? [process.env.OFFICIAL_HOST] : ['three', 'web']) {
      assert.ok(['three', 'web'].includes(h));
      await run(browser, id, h);
    }
} finally {
  // A Chrome updater can keep inherited stdio open long after the
  // browser is disconnected. Do not wait indefinitely for those pipes.
  let timer;
  try {
    await Promise.race([
      browser.close(),
      new Promise((resolve, reject) => {
        timer = setTimeout(
          () => (browser.isConnected() ? reject(Error('Browser shutdown timed out')) : resolve()),
          8000,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

// Chrome's updater on macOS can inherit Playwright's output pipes after
// the browser exits. This standalone CLI has written every report synchronously.
// Drain the last progress line and exit only after successful browser teardown.
await new Promise((resolve) => process.stdout.write('', resolve));
process.exit(process.exitCode ?? 0);
