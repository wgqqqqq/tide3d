// After node tools/three/build.mjs and cargo build --release -p tide3d-js --bin tide-js.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync as read, writeFileSync as write } from 'node:fs';
import { join, resolve } from 'node:path';
import { pixels } from '../../agent/pixels.mjs';
import { launch } from '../../compare/browser.mjs';
import { difference, png } from '../../compare/frame-metrics.mjs';
import { bundleGame } from '../native/game-bundle.mjs';
import { width, height, gtao, contact, openFloor, delta } from './hdr-scene.mjs';

const root = resolve(process.env.HDR_CHAIN_OUT || 'target/hdr-chain');
const { bundle, buildId } = await bundleGame('tools/three/reference/hdr-chain.js');
mkdirSync(root, { recursive: true });
const entry = join(root, 'game.js');
write(entry, bundle);
execFileSync(process.env.TIDE_JS_BIN || 'target/release/tide-js', [
  '--record',
  entry,
  root,
  String(width),
  String(height),
  '16',
]);

const browser = await launch();
const report = { width, height, gtao, buildId, browser: browser.version(), shots: {} };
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
  for (let i = 1; i <= 16; i++) {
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
    if (!['ao', 'plain'].includes(capture))
      assert.deepEqual(views.toSorted(), ['color', 'normal-material', 'reflectance-depth']);
    metal[capture] = read(file + '.rgba');
    write(file + '-metal.png', png(metal[capture], width, height));
    web[capture] = await pixels(page, await page.screenshot({ path: file + '-web.png' }));
    assert.deepEqual(errors, []);
    const crossHost = difference(metal[capture], web[capture]);
    assert.ok(crossHost.mae < 0.1 && !crossHost.over16, capture + ' ' + JSON.stringify(crossHost));
    report.shots[capture] = { views, crossHost };
    report.webAdapter = adapter;
    if (done) break;
    await page.evaluate(() => (globalThis.__tideReplayProbe = null));
  }
} finally {
  await browser.close();
}

for (const [host, frames] of Object.entries({ metal, web })) {
  const { full, layers, sharp, ao, plain, restored } = frames;
  const measures = {
    reflectionBlue: delta(full, frames['no-ssr'], 2, 292, 307, 56, 32),
    // Left of both the reflection and its defocus fringe. The direct
    // lamp is unchanged, so only reflected HDR can add a halo here.
    reflectedHaloBlue: delta(full, frames['no-ssr'], 2, 249, 312, 8, 29),
    haloBlue: delta(full, frames['no-bloom'], 2, 290, 119, 60, 16),
    defocusRed: delta(full, sharp, 0, 460, 191, 30, 3),
    contactRed: delta(frames['no-ao'], full, 0, ...contact),
    standaloneContactRed: delta(plain, ao, 0, ...contact),
    openFloorRed: delta(plain, ao, 0, ...openFloor),
  };
  console.log(host, measures);
  assert.ok(measures.reflectionBlue > 50, 'Missing reflected lamp');
  assert.ok(measures.reflectedHaloBlue > 10, 'Reflections did not contribute to bloom');
  assert.ok(measures.haloBlue > 15, 'Bloom lost radiance above its 1.5 threshold');
  assert.ok(measures.defocusRed > 5, 'Bokeh must use view depth after alpha was overwritten');
  assert.ok(measures.contactRed > 2 && measures.standaloneContactRed > 2, 'Missing occlusion');
  assert.ok(Math.abs(measures.openFloorRed) < 1, 'AO darkened the flat control surface');
  for (const [x, y, channel] of [
    [320, 200, 0],
    [320, 315, 1],
    [320, 50, 2],
  ]) {
    const rgb = layers.subarray((width * y + x) * 4, (width * y + x) * 4 + 3);
    const other = Math.max(rgb[(channel + 1) % 3], rgb[(channel + 2) % 3]);
    assert.ok(rgb[channel] > 150 && rgb[channel] > other + 80, 'Wrong layer ' + rgb);
  }
  assert.equal(difference(full, restored).changed, 0, 'Effect toggles left stale data');
  report[host] = measures;
}
write(join(root, 'report.json'), JSON.stringify(report, null, 2) + '\n');
console.log(root);
