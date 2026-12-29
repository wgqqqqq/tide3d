// Run after the shared WebGPU backend build. Exercise real panel and key
// input, then isolate each texture's contribution while the light is fixed.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { launch } from '../../compare/browser.mjs';
import { bundleGame } from '../native/game-bundle.mjs';

const entry = 'examples/forge-lab/main.ts';
const out = resolve('target/forge-lab-check/web');
mkdirSync(out, { recursive: true });
const observer = `
globalThis.readForge = () => {
  const stats = game.renderer?.info.tide;
  if (!stats) return null;
  const {surfaceBatches, surfaceEdits, textureUploads, pendingSurfaceMaps, overlayMeshes, adapter, path} = stats;
  return {tick: game.tick, elapsed, paused, surfaceBatches, surfaceEdits, textureUploads, pendingSurfaceMaps, overlayMeshes, adapter, path};
};
globalThis.changeForge = (slot) => {
  if (!paused) throw Error('Pause the sample first');
  for (const key of ['normalMap','roughnessMap','metalnessMap'])
    finishes[2][key] = slot === key ? null : maps[key];
};
`;
const test = await bundleGame(entry, {
  plugins: [
    {
      name: 'forge-test',
      setup(api) {
        api.onLoad({ filter: /forge-lab[/\\]main\.ts$/ }, ({ path }) => ({
          contents: readFileSync(path, 'utf8') + '\n' + observer,
          loader: 'ts',
        }));
      },
    },
  ],
});
const report = {
  build: (await bundleGame(entry)).buildId,
  verificationBuild: test.buildId,
  viewport: { width: 1280, height: 800 },
  captures: {},
  changedPixels: {},
};
const browser = await launch();
try {
  const page = await browser.newPage({ viewport: report.viewport, hasTouch: true });
  const errors = [];
  page.on('pageerror', (e) => {
    errors.push(e.message);
    console.error(e.message);
  });
  page.on('console', (m) => {
    if (m.type() === 'error' || /validation error/i.test(m.text())) {
      errors.push(m.text());
      console.error(m.text().slice(0, 500));
    }
  });
  const files = {
    '/': ['text/html; charset=utf-8', readFileSync('tools/three/native/game.html')],
    '/game.js': ['text/javascript', test.bundle],
    '/backend.js': ['text/javascript', readFileSync('target/tide3d-three/backend.js')],
    '/backend_bg.wasm': ['application/wasm', readFileSync('target/tide3d-three/backend_bg.wasm')],
  };
  await page.route('http://127.0.0.1/**', (r) => {
    const file = files[new URL(r.request().url()).pathname];
    return file ? r.fulfill({ contentType: file[0], body: file[1] }) : r.fulfill({ status: 204 });
  });
  await page.goto('http://127.0.0.1/');
  const capture = async (label, paused, tick = 5) => {
    const handle = await page.waitForFunction(
      ({ paused, tick }) => {
        const s = globalThis.readForge?.();
        return s?.paused === paused && s.tick >= tick && !s.surfaceEdits && !s.textureUploads && s;
      },
      { paused, tick },
      { timeout: 15000 },
    );
    const state = await handle.jsonValue();
    await handle.dispose();
    assert.equal(state.surfaceBatches, 2);
    assert.equal(state.pendingSurfaceMaps, 0);
    assert.equal(state.overlayMeshes, 2);
    report.captures[label] = state;
    return page.screenshot({ path: join(out, label + '.png') });
  };
  await capture('running', false);
  await page.touchscreen.tap(1100, 88);
  const reference = await capture('paused', true);
  const { elapsed } = report.captures.paused;
  for (const slot of ['normalMap', 'roughnessMap', 'metalnessMap', 'restore']) {
    const start = await page.evaluate((slot) => {
      changeForge(slot);
      return readForge().tick;
    }, slot);
    const png = await capture(slot, true, start + 8);
    assert.equal(report.captures[slot].elapsed, elapsed);
    // Compare the UI-free band, divided at the midpoints between rotor axes.
    const counts = await page.evaluate(
      async (images) => {
        const canvas = document.createElement('canvas');
        canvas.width = 1280;
        canvas.height = 800;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        const pixels = [];
        for (const src of images) {
          const image = new Image();
          image.src = 'data:image/png;base64,' + src;
          await image.decode();
          ctx.drawImage(image, 0, 0);
          pixels.push(ctx.getImageData(0, 150, 1280, 480).data);
        }
        const counts = [0, 0, 0];
        for (let i = 0; i < pixels[0].length; i += 4) {
          const x = (i / 4) % 1280;
          if ([0, 1, 2].some((c) => Math.abs(pixels[0][i + c] - pixels[1][i + c]) > 2))
            counts[x < 440 ? 0 : x < 840 ? 1 : 2]++;
        }
        return counts;
      },
      [reference.toString('base64'), png.toString('base64')],
    );
    report.changedPixels[slot] = counts;
    assert.deepEqual(counts.slice(0, 2), [0, 0]);
    if (slot === 'restore') assert.equal(counts[2], 0);
    else assert(counts[2] > 1000, slot + ' ' + counts);
  }
  await page.keyboard.press('Space');
  await capture('resumed', false);
  assert(report.captures.resumed.elapsed > elapsed);
  assert.deepEqual(errors, []);
  writeFileSync(join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(out, report.changedPixels);
} finally {
  await browser.close();
}
