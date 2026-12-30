// Run from the repository root after building the SDK and tide-js.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync as read, writeFileSync as write, mkdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { launch } from '../../compare/browser.mjs';
import { png } from '../../compare/frame-metrics.mjs';
import { bundleGame } from '../native/game-bundle.mjs';
import { frameDiff } from './capture-run.mjs';

const root = resolve('target/reflection-history');
mkdirSync(root, { recursive: true });
const input = resolve('tools/three/reference/reflection-history.js');
const cases = [
  'control',
  'reuse',
  'pan',
  'reset',
  'occlusion',
  'cut',
  'object',
  'combined',
  'dolly',
  'rotate',
  'replace',
  'skin',
  'morph',
  'skinStill',
  'morphStill',
];
const file = (host, mode) => join(root, host + '-' + mode + '.png');
const expect = (mode) =>
  ['reset', 'control'].includes(mode)
    ? 'current-frame'
    : ['object', 'combined', 'dolly', 'rotate', 'replace', 'skin', 'morph'].includes(mode)
      ? 'object-reprojection'
      : 'camera-reprojection';
const width = 640,
  height = 400;

const driver = join(root, 'native-driver.js');
write(
  driver,
  `const { renderer,draw,pipeline }=globalThis.historyFixture;
let tick=0;
renderer.setAnimationLoop(()=>{
 const path=draw(globalThis.variant,tick++%2===0);
 globalThis.__tideReplayProbe={path, motionDraws:pipeline.info.motionDraws};
});`,
);
const { bundle } = await bundleGame(input, { after: [driver] });
for (const name of cases)
  write(join(root, name + '.js'), 'globalThis.variant=' + JSON.stringify(name) + ';\n' + bundle);
write(join(root, 'manifest.json'), JSON.stringify({ cases: cases.map((name) => ({ name })) }));
execFileSync(process.env.TIDE_JS_BIN || resolve('target/release/tide-js'), [root]);
const platform = { darwin: 'macos', win32: 'windows' }[process.platform] ?? process.platform;
let backend;
for (const name of cases) {
  const f = join(root, 'results', platform, name);
  const result = JSON.parse(read(f + '.json'));
  assert.equal(result.probe.path, expect(name));
  assert.equal(result.probe.motionDraws, expect(name) === 'object-reprojection' ? 1 : 0);
  assert.deepEqual([result.width, result.height], [width, height]);
  backend = result.backend;
  write(file('native', name), png(read(f + '.rgba'), width, height));
}
const browser = await launch();
try {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error' || /validation error|device lost/i.test(m.text()))
      errors.push(m.text());
  });
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    const p = url.pathname;
    if (url.origin !== 'http://127.0.0.1') return route.abort();
    if (p === '/')
      return route.fulfill({
        contentType: 'text/html',
        body: '<style>body{margin:0}</style><script type="importmap">{"imports":{"three/webgpu":"/webgpu.js"}}</script><script type="module" src="/fixture.js"></script>',
      });
    if (p === '/favicon.ico') return route.fulfill({ status: 204 });
    assert.match(p, /^\/[a-zA-Z0-9._-]+$/);
    return route.fulfill({
      contentType: p.endsWith('.wasm') ? 'application/wasm' : 'text/javascript',
      body: read(p === '/fixture.js' ? input : 'target/tide3d-three' + p),
    });
  });
  await page.goto('http://127.0.0.1/');
  assert.deepEqual(errors, []);
  await page.evaluate(async () => {
    const { renderer } = globalThis.historyFixture;
    document.body.append(renderer.domElement);
    await renderer.init();
    if (!renderer.domElement.getContext('webgpu')) throw Error('WebGPU is required');
  });
  for (const name of cases) {
    const path = await page.evaluate(async (mode) => {
      const { pipeline, draw } = globalThis.historyFixture;
      pipeline.resetHistory();
      const step = () => new Promise((resolve) => requestAnimationFrame(resolve));
      draw(mode, true);
      await step();
      const path = draw(mode, false);
      await step();
      await step();
      return { path, motionDraws: pipeline.info.motionDraws };
    }, name);
    assert.equal(path.path, expect(name));
    assert.equal(path.motionDraws, expect(name) === 'object-reprojection' ? 1 : 0);
    await page.screenshot({ path: file('web', name) });
    assert.deepEqual(errors, []);
  }
  const report = {
    width,
    height,
    backend,
    web: browser.version(),
    source: createHash('sha256').update(read(input)).digest('hex'),
    modes: cases.map((id) => ({
      id,
      path: expect(id),
      motionDraws: expect(id) === 'object-reprojection' ? 1 : 0,
    })),
    results: {},
  };
  for (const host of ['web', 'native']) {
    const result = (report.results[host] = {});
    for (const mode of cases.slice(1)) {
      result[mode] = await frameDiff(page, file(host, 'control'), file(host, mode), width, height);
    }
    for (const mode of [
      'reuse',
      'pan',
      'object',
      'combined',
      'dolly',
      'rotate',
      'skin',
      'morph',
      'skinStill',
      'morphStill',
    ]) {
      assert.ok(result[mode].pixelsOver2 > 5000, host + ' missing reprojected reflection ' + mode);
      const above = await frameDiff(page, file(host, 'control'), file(host, mode), width, height, [
        0,
        0,
        width,
        220,
      ]);
      assert.equal(above.changedPixels, 0, host + ' history leaked into direct lighting');
    }
    for (const mode of ['reset', 'occlusion', 'cut', 'replace']) {
      assert.equal(result[mode].changedPixels, 0, host + ' stale history after ' + mode);
    }
    result.alignment = await frameDiff(page, file(host, 'pan'), file(host, 'reuse'), width, height);
    assert.ok(result.alignment.mae < 0.01, host + ' previous camera projection mismatch');
    for (const mode of [
      'object',
      'combined',
      'dolly',
      'rotate',
      'skin',
      'morph',
      'skinStill',
      'morphStill',
    ]) {
      const aligned = await frameDiff(page, file(host, mode), file(host, 'reuse'), width, height);
      result[mode + 'Alignment'] = aligned;
      assert.ok(
        aligned.mae < 0.01,
        host + ' ' + mode + ' object reprojection mismatch ' + JSON.stringify(aligned),
      );
    }
    console.log(host, result);
  }
  report.crossHost = {};
  for (const mode of cases) {
    const comparison = await frameDiff(
      page,
      file('web', mode),
      file('native', mode),
      width,
      height,
    );
    assert.ok(comparison.mae < 0.1, mode + ' web/native mismatch');
    report.crossHost[mode] = comparison;
  }
  write(join(root, 'report.json'), JSON.stringify(report, null, 2) + '\n');
} finally {
  await browser.close();
}
