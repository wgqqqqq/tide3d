// From the repo root after tools/three/build.mjs and a release tide-js build.
// Compare the same scene and four single-factor edits on three real GPU paths.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync as read, writeFileSync as write } from 'node:fs';
import { join, resolve } from 'node:path';
import { launch } from '../../compare/browser.mjs';
import { png } from '../../compare/frame-metrics.mjs';
import { bundleGame } from '../native/game-bundle.mjs';
import { git, revision, sha } from '../official/assets.mjs';
import { frameDiff } from './capture-run.mjs';

const width = 640,
  height = 400;
const root = resolve('target/node-surfaces');
const input = resolve('tools/three/reference/node-surfaces.js');
const edits = ['cast', 'receive', 'environment', 'uniform'];
const modes = ['base', ...edits];
const file = (host, mode) => join(root, host + '-' + mode + '.png');
mkdirSync(root, { recursive: true });

async function native() {
  const driver = join(root, 'driver.js');
  write(
    driver,
    `
    const { renderer, draw } = globalThis.nodeCase;
    let tick = 0;
    renderer.setAnimationLoop(() => {
      draw(tick++ <= 5 ? 'base' : globalThis.edit);
      const { nodeSurfaceMeshes, nodeProgramMeshes, nodeShaderMeshes } = renderer.info.tide;
      globalThis.__tideReplayProbe = { nodeSurfaceMeshes, nodeProgramMeshes, nodeShaderMeshes };
    });
  `,
  );
  const { bundle } = await bundleGame(input, { after: [driver] });
  for (const edit of edits)
    write(join(root, edit + '.js'), 'globalThis.edit=' + JSON.stringify(edit) + ';\n' + bundle);
  write(join(root, 'manifest.json'), JSON.stringify({ cases: edits.map((name) => ({ name })) }));
  execFileSync(process.env.TIDE_JS_BIN || resolve('target/release/tide-js'), [root]);
  const platform = { darwin: 'macos', win32: 'windows' }[process.platform] ?? process.platform;
  let base, device;
  for (const edit of edits) {
    const path = join(root, 'results', platform, edit);
    const result = JSON.parse(read(path + '.json', 'utf8'));
    device = { adapter: result.adapter, backend: result.backend, tideDraws: result.probe };
    assert.deepEqual([result.width, result.height], [width, height]);
    assert.ok(
      result.trace.every((frame) =>
        frame.passes.some(
          (p) =>
            p.nodeSurfaceMeshes === 2 &&
            p.nodeProgramMeshes === 2 &&
            p.nodeShaderMeshes === 0 &&
            p.samples === 4,
        ),
      ),
    );
    assert.deepEqual(result.probe, {
      nodeSurfaceMeshes: 2,
      nodeProgramMeshes: 2,
      nodeShaderMeshes: 0,
    });
    const first = read(path + '-5.rgba');
    if (base) assert.ok(base.equals(first), 'Inconsistent QuickJS starting frame');
    base = first;
    write(file('native', edit), png(read(path + '.rgba'), width, height));
  }
  write(file('native', 'base'), png(base, width, height));
  return device;
}

async function web(browser, host) {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error' || /validation error|device lost/i.test(m.text()))
      errors.push(m.text());
  });
  const tide = host === 'web';
  const imports = {
    'three/webgpu': tide ? '/sdk/webgpu.js' : '/build/three.webgpu.js',
    'three/tsl': tide ? '/sdk/webgpu.js' : '/build/three.tsl.js',
  };
  const html = `<!doctype html><style>body{margin:0}</style>
    <script type="importmap">${JSON.stringify({ imports })}</script>
    <script type="module" src="/scene.js"></script>`;
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    const p = url.pathname;
    if (url.origin !== 'http://127.0.0.1') return route.abort();
    if (p === '/') return route.fulfill({ contentType: 'text/html', body: html });
    if (p === '/favicon.ico') return route.fulfill({ status: 204 });
    assert.match(p, /^\/(scene\.js|(?:sdk|build)\/[a-zA-Z0-9._-]+)$/);
    const body =
      p === '/scene.js'
        ? read(input)
        : p.startsWith('/sdk/')
          ? read('target/tide3d-three/' + p.slice(5))
          : git(p.slice(1));
    return route.fulfill({
      contentType: p.endsWith('.wasm') ? 'application/wasm' : 'text/javascript',
      body,
    });
  });
  await page.goto('http://127.0.0.1/');
  assert.deepEqual(errors, []);
  await page.evaluate(async () => {
    const { renderer } = window.nodeCase;
    document.body.append(renderer.domElement);
    await renderer.init();
    if (!renderer.domElement.getContext('webgpu')) throw Error('Expected WebGPU');
  });
  for (const mode of modes) {
    const count = await page.evaluate(async (mode) => {
      const { draw, renderer } = window.nodeCase;
      draw(mode);
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const info = renderer.info.tide;
      return (
        info && [
          info.nodeSurfaceMeshes,
          info.nodeProgramMeshes,
          info.nodeShaderMeshes,
          info.samples,
        ]
      );
    }, mode);
    if (tide) assert.deepEqual(count, [2, 2, 0, 4]);
    await page.screenshot({ path: file(host, mode) });
    assert.deepEqual(errors, []);
  }
  await page.close();
}

const device = await native();
const browser = await launch();
try {
  await web(browser, 'upstream');
  await web(browser, 'web');
  const page = await browser.newPage();
  const report = {
    revision,
    source: sha(read(input)),
    ...device,
    browser: browser.version(),
    width,
    height,
    samples: 4,
    nativeCapture: 'offscreen',
    changes: {},
    comparisons: {},
  };
  for (const host of ['upstream', 'web', 'native']) {
    const changes = (report.changes[host] = {});
    for (const edit of edits) {
      const diff = await frameDiff(page, file(host, 'base'), file(host, edit), width, height);
      changes[edit] = diff;
      assert.ok(
        diff.pixelsOver2 > (['cast', 'receive'].includes(edit) ? 8000 : 100000),
        host + ' missing pixel response to ' + edit + ': ' + JSON.stringify(diff),
      );
    }
    const off = await frameDiff(page, file(host, 'cast'), file(host, 'receive'), width, height);
    assert.equal(off.pixelsOver2, 0, host + ' cast/receive switches disagree');
  }
  for (const mode of modes) {
    const diff = (a, b) => frameDiff(page, file(a, mode), file(b, mode), width, height);
    report.comparisons[mode] = {
      web: await diff('upstream', 'web'),
      native: await diff('upstream', 'native'),
      webNative: await diff('web', 'native'),
    };
  }
  write(join(root, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  for (const [mode, diff] of Object.entries(report.comparisons)) {
    for (const [pair, metrics] of Object.entries(diff)) {
      assert.ok(
        metrics.mae < 1 && metrics.pctOver16 < 1,
        mode + ' ' + pair + ' diverged: ' + JSON.stringify(metrics),
      );
    }
  }
  console.log(JSON.stringify(report, null, 2));
} finally {
  await browser.close();
}
