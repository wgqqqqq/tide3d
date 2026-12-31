// After node tools/three/build.mjs and cargo build --release -p tide3d-js --bin tide-js.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync as read, writeFileSync as write } from 'node:fs';
import { join, resolve } from 'node:path';
import { pixels } from '../../agent/pixels.mjs';
import { launch } from '../../compare/browser.mjs';
import { difference, png } from '../../compare/frame-metrics.mjs';
import { bundleGame } from '../native/game-bundle.mjs';
import { width, height } from './hdr-scene.mjs';

const root = resolve(process.env.CINEMATIC_OUT || 'target/cinematic');
const { bundle, buildId } = await bundleGame('tools/three/reference/cinematic.js');
mkdirSync(root, { recursive: true });
const entry = join(root, 'game.js');
write(entry, bundle);
execFileSync(process.env.TIDE_JS_BIN || 'target/release/tide-js', [
  '--record',
  entry,
  root,
  String(width),
  String(height),
  '36',
]);

const browser = await launch();
const report = { width, height, buildId, browser: browser.version(), shots: {} };
const metal = {},
  web = {};
try {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
  const files = {
    '/': ['text/html', read('tools/three/native/game.html')],
    '/game.js': ['text/javascript', bundle],
    '/backend.js': ['text/javascript', read('target/tide3d-three/backend.js')],
    '/backend_bg.wasm': ['application/wasm', read('target/tide3d-three/backend_bg.wasm')],
  };
  await page.route('http://127.0.0.1/**', (route) => {
    const f = files[new URL(route.request().url()).pathname];
    return f ? route.fulfill({ contentType: f[0], body: f[1] }) : route.fulfill({ status: 204 });
  });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error' || /validation error|device lost/i.test(m.text()))
      errors.push(m.text());
  });
  await page.addInitScript(() =>
    addEventListener('error', (e) => (globalThis.__hdrError = e.message)),
  );
  await page.goto('http://127.0.0.1/');
  for (let i = 1; i <= 32; i++) {
    const state = await page.waitForFunction(
      () => globalThis.__hdrError || globalThis.__tideReplayProbe,
    );
    const probe = await state.jsonValue();
    if (typeof probe === 'string') throw Error(probe);
    const { capture, views, adapter, done } = probe;
    const file = join(root, capture);
    const native = JSON.parse(read(file + '.json'));
    assert.equal(native.backend, 'Metal');
    assert.equal(native.surface, false);
    assert.equal(native.offscreenFrames, i);
    assert.match(adapter, /^WebGPU/);
    assert.deepEqual(native.state.views, views);
    if (capture.startsWith('combined'))
      assert.deepEqual(views, [
        'color',
        'normal-material',
        'reflectance-depth',
        'color',
        'color-depth',
      ]);
    metal[capture] = read(file + '.rgba');
    write(file + '-metal.png', png(metal[capture], width, height));
    web[capture] = await pixels(page, await page.screenshot({ path: file + '-web.png' }));
    assert.deepEqual(errors, []);
    const crossHost = difference(metal[capture], web[capture]);
    assert.ok(views.length > 0 && !report.shots[capture], capture);
    assert.ok(crossHost.mae < 0.1 && crossHost.over16 === 0, capture + JSON.stringify(crossHost));
    report.shots[capture] = { views, crossHost };
    report.webAdapter = adapter;
    if (done) break;
    await page.evaluate(() => (globalThis.__tideReplayProbe = null));
  }
} finally {
  await browser.close();
}

for (const [host, frames] of Object.entries({ metal, web })) {
  assert.equal(Object.keys(frames).length, 32);
  const rgb = (name, x, y) =>
    Array.from(frames[name].slice((y * width + x) * 4, (y * width + x) * 4 + 3));
  assert.deepEqual(rgb('depth', 320, 30), [0, 0, 0]);
  assert.ok(rgb('depth', 320, 200)[0] > 100);
  assert.ok(rgb('material', 320, 320)[0] > 185 && rgb('material', 100, 320)[0] < 40);
  for (const [x, y] of [
    [1, 1],
    [321, 201],
    [635, 398],
  ]) {
    const [r, g, b] = rgb('mips', x, y);
    assert.ok(r > 180 && g > 180 && b === 0, 'MRT + mip ' + [r, g, b]);
    const [lr, lg, lb] = rgb('lut', x, y);
    assert.ok(lr > 235 && lg < 10 && lb < 10, 'LUT ' + [lr, lg, lb]);
  }
  for (const [key, other] of [
    ['shadow', 'base'],
    ['fog', 'shadow'],
    ['unshadowed', 'fog'],
    ['film', 'fog'],
    ['auto', 'film'],
    ['layer', 'auto'],
    ['move', 'full'],
    ['reset', 'move'],
    ['restored', 'base'],
    ['wet', 'base'],
    ['dryMask', 'base'],
    ['probe', 'base'],
    ['depth', 'base'],
    ['material', 'base'],
    ['dry', 'base'],
    ['velocity0', 'base'],
    ['velocity1', 'still'],
    ['taa1', 'taa0'],
    ['aces', 'agx'],
    ['streak', 'agx'],
    ['dirt', 'agx'],
    ['sharpen', 'agx'],
    ['combinedMove', 'combined'],
    ['resized', 'base'],
  ]) {
    const change = difference(frames[key], frames[other]);
    report.shots[key][host] = { other, ...change };
    if (['restored', 'dryMask', 'dry', 'velocity0'].includes(key))
      assert.equal(change.changed, 0, host + ' ' + key);
    else assert.ok(change.changed > 1000, host + ' ' + key);
    console.log(host, key, change);
  }
}
write(join(root, 'report.json'), JSON.stringify(report, null, 2) + '\n');
console.log(root);
