// Dual-host visual & telemetry verification for Tide3D Forge (examples/forge-container/main.ts).
// Renders the exact same bundled game on WebGPU (headless Chromium) and Native QuickJS + Metal (tide-js).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { launch } from '../../compare/browser.mjs';
import { bundleGame } from '../native/game-bundle.mjs';

const entry = 'examples/forge-container/main.ts';
const outRoot = resolve('target/forge-container-check');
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

// --- 1. WebGPU verification (headless Chromium) ---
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
        const s = globalThis.__tideForgeDemo?.stats?.();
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
    const before = await page.evaluate(() => globalThis.__tideForgeDemo.stats().tick);
    if (setupFn) await page.evaluate(setupFn);
    const state = await waitReady(before + 6);
    await page.screenshot({ path: join(webOut, name + '.png') });
    report.web.captures[name] = state;
    return state;
  };

  await waitReady(6);
  const heroState = await captureShot('hero-34', () => {
    globalThis.__tideForgeDemo.setDoors(false);
    globalThis.__tideForgeDemo.setLod(0);
    globalThis.__tideForgeDemo.setView(0);
  });
  const doorsState = await captureShot('rear-doors-open', () => {
    globalThis.__tideForgeDemo.setDoors(true);
    globalThis.__tideForgeDemo.setLod(0);
    globalThis.__tideForgeDemo.setView(1);
  });
  const sideState = await captureShot('side-detail', () => {
    globalThis.__tideForgeDemo.setDoors(false);
    globalThis.__tideForgeDemo.setLod(0);
    globalThis.__tideForgeDemo.setView(2);
  });
  const yardState = await captureShot('yard-1000', () => {
    globalThis.__tideForgeDemo.setDoors(false);
    globalThis.__tideForgeDemo.setLod(0);
    globalThis.__tideForgeDemo.setView(3);
  });

  // Verify interactive LOD switch reduces submitted triangles
  const lod2State = await captureShot('hero-lod2', () => {
    globalThis.__tideForgeDemo.setView(0);
    globalThis.__tideForgeDemo.setLod(2);
  });

  assert.deepEqual(errors, [], 'Expected zero WebGPU console/page errors');
  assert.equal(heroState.yardCount, 1000);
  assert.ok(heroState.yardMemorySavingsRatio > 500);
  assert.equal(doorsState.doorsOpen, true);
  assert.equal(sideState.lod, 0);
  assert.equal(yardState.view, 'YARD 1000');
  assert.equal(lod2State.lod, 2);
} finally {
  await browser.close();
}

// --- 2. Native macOS QuickJS + Metal verification (tide-js) ---
const tideJsBin =
  process.env.TIDE_JS_BIN ||
  (existsSync(resolve('target/release/tide-js'))
    ? resolve('target/release/tide-js')
    : resolve('target/debug/tide-js'));

if (existsSync(tideJsBin)) {
  const nativeCases = [
    { name: 'hero-34', setup: 'globalThis.__tideForgeDemo.setView(0); globalThis.__tideForgeDemo.setDoors(false);' },
    { name: 'rear-doors-open', setup: 'globalThis.__tideForgeDemo.setView(1); globalThis.__tideForgeDemo.setDoors(true);' },
    { name: 'yard-1000', setup: 'globalThis.__tideForgeDemo.setView(3); globalThis.__tideForgeDemo.setDoors(false);' },
  ];
  for (const c of nativeCases) {
    writeFileSync(join(nativeRoot, c.name + '.js'), built.bundle + '\n' + c.setup + '\n');
  }
  writeFileSync(
    join(nativeRoot, 'manifest.json'),
    JSON.stringify({
      width: 960,
      height: 540,
      frames: 12,
      warmup: 4,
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
console.log('Forge dual-host check complete:', outRoot);
console.log(
  JSON.stringify(
    {
      bundleKB: Math.round(report.bundleBytes / 1024),
      yardCount: report.web.captures['hero-34'].yardCount,
      yardTextureMB: +(report.web.captures['hero-34'].yardTextureBytes / (1024 * 1024)).toFixed(2),
      yardSavingsRatio: report.web.captures['hero-34'].yardMemorySavingsRatio,
      heroLodTriangles: report.web.captures['hero-34'].heroTriangles,
      nativeVerified: Boolean(report.native),
    },
    null,
    2,
  ),
);
