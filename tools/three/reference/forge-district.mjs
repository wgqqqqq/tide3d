// Dual-host visual verification + P5 offline bake CLI proof for Tide3D Forge District (P0-P5).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { launch } from '../../compare/browser.mjs';
import { bundleGame } from '../native/game-bundle.mjs';

const entry = 'examples/forge-district/main.ts';
const outRoot = resolve('target/forge-district-check');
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
  bakeCli: null,
  native: null,
};

let exportedManifest = null;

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
        const s = globalThis.__tideForgeDistrict?.stats?.();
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
    const before = await page.evaluate(() => globalThis.__tideForgeDistrict.stats().tick);
    if (setupFn) await page.evaluate(setupFn);
    const state = await waitReady(before + 6);
    await page.screenshot({ path: join(webOut, name + '.png') });
    report.web.captures[name] = state;
    return state;
  };

  await waitReady(6);
  const city = await captureShot('city-port', () => globalThis.__tideForgeDistrict.setView(0));
  await captureShot('boulevard', () => globalThis.__tideForgeDistrict.setView(1));
  await captureShot('coastline', () => globalThis.__tideForgeDistrict.setView(2));
  await captureShot('terminal', () => globalThis.__tideForgeDistrict.setView(3));
  exportedManifest = await page.evaluate(() => globalThis.__tideForgeDistrict.manifest());

  assert.deepEqual(errors, [], 'Expected zero WebGPU errors');
  assert.equal(city.district.buildings, 6);
  assert.equal(city.district.containers, 240);
  assert.equal(city.district.trees, 48);
} finally {
  await browser.close();
}

// --- Exercise P5 offline bake CLI (`tools/three/forge-bake.mjs`) on the exported manifest ---
const manifestPath = join(outRoot, 'district-manifest.json');
const archivePath = join(outRoot, 'district-baked.tfb');
writeFileSync(manifestPath, JSON.stringify(exportedManifest, null, 2));
const bakeOut = execFileSync(process.execPath, ['tools/three/forge-bake.mjs', manifestPath, archivePath], {
  encoding: 'utf8',
});
report.bakeCli = JSON.parse(bakeOut);
assert.equal(report.bakeCli.format, 'TFORGE1');
assert.ok(report.bakeCli.bakedMaterials >= 10);

// --- Native macOS QuickJS + Metal verification ---
const tideJsBin =
  process.env.TIDE_JS_BIN ||
  (existsSync(resolve('target/release/tide-js'))
    ? resolve('target/release/tide-js')
    : resolve('target/debug/tide-js'));

if (existsSync(tideJsBin)) {
  const nativeCases = [
    { name: 'city-port', setup: 'globalThis.__tideForgeDistrict.setView(0);' },
    { name: 'boulevard', setup: 'globalThis.__tideForgeDistrict.setView(1);' },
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
console.log('Forge P0-P5 district verification complete:', outRoot);
console.log(
  JSON.stringify(
    {
      bundleKB: Math.round(report.bundleBytes / 1024),
      district: report.web.captures['city-port'].district,
      bakedArchiveMaterials: report.bakeCli.bakedMaterials,
      bakedArchiveMB: +(report.bakeCli.outputBytes / (1024 * 1024)).toFixed(2),
      bakeCliElapsedMs: report.bakeCli.elapsedMs,
      nativeStartupEvalMs: report.native
        ? Math.round(report.native.cases['city-port'].startup.evalMs)
        : null,
      nativeMedianCpuMs: report.native
        ? +report.native.cases['city-port'].median.toFixed(3)
        : null,
    },
    null,
    2,
  ),
);
