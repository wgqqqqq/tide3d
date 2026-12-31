// Dual-host visual & telemetry verification for Tide3D Forge P2 Harbor (examples/forge-harbor/main.ts).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { launch } from '../../compare/browser.mjs';
import { bundleGame } from '../native/game-bundle.mjs';

const entry = 'examples/forge-harbor/main.ts';
const outRoot = resolve('target/forge-harbor-check');
const webOut = join(outRoot, 'web');
const nativeRoot = join(outRoot, 'native');
mkdirSync(webOut, { recursive: true });
mkdirSync(nativeRoot, { recursive: true });

const built = await bundleGame(entry);
const viewport = { width: 1280, height: 720 };
const report = {
  entry,
  buildId: built.buildId,
  bundleBytes: built.bundle.length,
  viewport,
  web: { captures: {} },
  native: null,
};

const browser = await launch();
try {
  const page = await browser.newPage({ viewport, hasTouch: true });
  const errors = [];
  page.on('pageerror', (e) => {
    errors.push(e.message);
    console.error('[web pageerror]', e.message);
  });
  page.on('console', (m) => {
    if (m.type() === 'error' || /validation error|device lost/i.test(m.text())) {
      errors.push(m.text());
      console.error('[web console]', m.text().slice(0, 400));
    }
  });
  const files = {
    '/': ['text/html; charset=utf-8', readFileSync('tools/three/native/game.html')],
    '/game.js': ['text/javascript', built.bundle],
    '/backend.js': ['text/javascript', readFileSync('target/tide3d-three/backend.js')],
    '/backend_bg.wasm': ['application/wasm', readFileSync('target/tide3d-three/backend_bg.wasm')],
  };
  await page.route('http://127.0.0.1/**', (r) => {
    const file = files[new URL(r.request().url()).pathname];
    return file ? r.fulfill({ contentType: file[0], body: file[1] }) : r.fulfill({ status: 204 });
  });
  await page.goto('http://127.0.0.1/');

  const waitReady = async (minTick) => {
    const handle = await page.waitForFunction(
      (t) => {
        const s = globalThis.__tideForgeHarbor?.stats?.();
        return s && s.tick >= t && s.renderer && !s.renderer.pendingSurfaceMaps && s;
      },
      minTick,
      { timeout: 25000 },
    );
    const val = await handle.jsonValue();
    await handle.dispose();
    return val;
  };

  const captureShot = async (name, setupFn) => {
    const before = await page.evaluate(() => globalThis.__tideForgeHarbor.stats().tick);
    if (setupFn) await page.evaluate(setupFn);
    const state = await waitReady(before + 6);
    await page.screenshot({ path: join(webOut, name + '.png') });
    report.web.captures[name] = state;
    return state;
  };

  await waitReady(6);
  const overview = await captureShot('port-overview', () => globalThis.__tideForgeHarbor.setView(0));
  await captureShot('quay-ship', () => globalThis.__tideForgeHarbor.setView(1));
  await captureShot('warehouses', () => globalThis.__tideForgeHarbor.setView(2));
  await captureShot('yard-cranes', () => globalThis.__tideForgeHarbor.setView(3));

  assert.deepEqual(errors, [], 'Expected zero WebGPU errors');
  assert.equal(overview.harbor.cranes, 3);
  assert.equal(overview.harbor.warehouses, 3);
  assert.equal(overview.harbor.freighters, 2);
  assert.equal(overview.harbor.containers, 480);
} finally {
  await browser.close();
}

const tideJsBin =
  process.env.TIDE_JS_BIN ||
  (existsSync(resolve('target/release/tide-js'))
    ? resolve('target/release/tide-js')
    : resolve('target/debug/tide-js'));

if (existsSync(tideJsBin)) {
  const nativeCases = [
    { name: 'port-overview', setup: 'globalThis.__tideForgeHarbor.setView(0);' },
    { name: 'quay-ship', setup: 'globalThis.__tideForgeHarbor.setView(1);' },
  ];
  for (const c of nativeCases) {
    writeFileSync(join(nativeRoot, c.name + '.js'), built.bundle + '\n' + c.setup + '\n');
  }
  writeFileSync(
    join(nativeRoot, 'manifest.json'),
    JSON.stringify({
      width: 640,
      height: 400,
      frames: 36,
      warmup: 6,
      cases: nativeCases.map((c) => ({ name: c.name })),
    }),
  );
  execFileSync(tideJsBin, [nativeRoot], { stdio: 'inherit' });
  const platform = { darwin: 'macos', win32: 'windows' }[process.platform] ?? process.platform;
  const nativeResults = join(nativeRoot, 'results', platform);
  const summary = {};
  for (const c of nativeCases) {
    const jsonPath = join(nativeResults, c.name + '.json');
    if (existsSync(jsonPath)) summary[c.name] = JSON.parse(readFileSync(jsonPath, 'utf8'));
  }
  report.native = { binary: tideJsBin, resultsDir: nativeResults, cases: summary };
}

writeFileSync(join(outRoot, 'report.json'), JSON.stringify(report, null, 2) + '\n');
console.log('Forge P2 harbor dual-host check complete:', outRoot);
console.log(
  JSON.stringify(
    {
      bundleKB: Math.round(report.bundleBytes / 1024),
      harbor: report.web.captures['port-overview'].harbor,
      nativeStartupEvalMs: report.native
        ? Math.round(report.native.cases['port-overview'].startup.evalMs)
        : null,
      nativeMedianCpuMs: report.native
        ? +report.native.cases['port-overview'].median.toFixed(3)
        : null,
    },
    null,
    2,
  ),
);
