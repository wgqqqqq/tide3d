// Usage: node tools/three/packet-web.mjs target/compatibility2/view.tide target/compatibility2/results/web
// This page only loads the Rust/Wasm backend and a local, frozen TIDEGPU1 view.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, open, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { launch } from '../compare/browser.mjs';

const [packet, out] = process.argv.slice(2);
assert(packet && out, 'Expected a .tide packet and an output directory');
const base = 'http://127.0.0.1:8041';
const bindings = resolve(process.env.TIDE_PACKET_SDK || 'target/tide3d-three');
const width = 640,
  height = 400,
  frames = 36,
  warmup = 6;
const html = `<!doctype html><meta charset="utf-8"><link rel="icon" href="data:,">
<style>body{margin:0}canvas{display:block}</style><canvas width="${width}" height="${height}"></canvas>`;
const errors = [];
const hash = createHash('sha256');
const chunk = 4 * 1024 * 1024;
await mkdir(out, { recursive: true });
const file = await open(packet, 'r');
let browser;
try {
  const { size } = await file.stat();
  assert(size >= 12, 'Truncated packet');
  let next = 0;
  browser = await launch();
  const page = await browser.newPage({
    viewport: { width, height },
    deviceScaleFactor: 1,
    serviceWorkers: 'block',
  });
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  // No listener or network access. Keep each Playwright message bounded even
  // when the scene contains hundreds of megabytes of uncompressed textures.
  await page.route('**/*', async (route) => {
    const u = new URL(route.request().url());
    if (u.origin === base) {
      if (u.pathname === '/')
        return route.fulfill({
          contentType: 'text/html',
          headers: {
            'Cross-Origin-Opener-Policy': 'same-origin',
            'Cross-Origin-Embedder-Policy': 'require-corp',
          },
          body: html,
        });
      if (u.pathname === '/backend.js' || u.pathname === '/backend_bg.wasm')
        return route.fulfill({
          contentType: u.pathname.endsWith('.js') ? 'text/javascript' : 'application/wasm',
          path: join(bindings, u.pathname.slice(1)),
        });
      if (u.pathname === '/view/' + next && next < size) {
        const body = Buffer.alloc(Math.min(size - next, chunk));
        const { bytesRead } = await file.read(body, 0, body.length, next);
        if (bytesRead !== body.length) return route.abort();
        next += bytesRead;
        hash.update(body);
        return route.fulfill({ contentType: 'application/octet-stream', body });
      }
    }
    errors.push('Unexpected resource: ' + u.pathname);
    return route.abort();
  });
  await page.goto(base);
  const stats = await page.evaluate(
    async ({ size, chunk, frames, warmup }) => {
      if (!navigator.gpu) throw Error('WebGPU unavailable');
      const { default: init, preparePacket } = await import('/backend.js');
      await init();
      const bytes = new Uint8Array(size);
      for (let offset = 0; offset < size; offset += chunk) {
        const response = await fetch('/view/' + offset);
        if (!response.ok) throw Error('Packet chunk unavailable');
        bytes.set(new Uint8Array(await response.arrayBuffer()), offset);
      }
      const setup = performance.now();
      const renderer = await preparePacket(document.querySelector('canvas'), bytes);
      window.packetRenderer = renderer; // Keep the surface alive until capture.
      const setupMs = performance.now() - setup;
      const cpu = [],
        completion = [];
      for (let tick = 0; tick < frames; tick++) {
        await new Promise(requestAnimationFrame);
        const start = performance.now();
        if (!renderer.draw()) throw Error('No submission for frame ' + tick);
        const submitted = performance.now() - start;
        await renderer.completion();
        const finished = performance.now() - start;
        if (tick >= warmup) {
          cpu.push(submitted);
          completion.push(finished);
        }
      }
      await new Promise(requestAnimationFrame);
      return {
        setupMs,
        cpu,
        completion,
        draws: renderer.draws(),
        instances: renderer.instances(),
        path: renderer.path(),
        dispatches: renderer.dispatches(),
        adapter: renderer.adapter(),
      };
    },
    { size, chunk, frames, warmup },
  );
  assert.equal(next, size);
  assert.equal(stats.cpu.length, frames - warmup);
  assert.equal(stats.completion.length, stats.cpu.length);
  assert(stats.cpu.every((ms, i) => ms >= 0 && stats.completion[i] >= ms));
  assert(stats.adapter.startsWith('WebGPU') && stats.instances > 0 && stats.draws > 0);
  await page.screenshot({ path: join(out, 'view.png') });
  await page.evaluate(() => window.packetRenderer.free());
  assert.deepEqual(errors, []);
  const sorted = [...stats.cpu].sort((a, b) => a - b);
  const n = sorted.length;
  const report = {
    name: 'view',
    backend: 'WebGPU',
    browser: browser.version(),
    width,
    height,
    frames,
    warmup,
    packetBytes: size,
    packetSha256: hash.digest('hex'),
    median: (sorted[Math.floor((n - 1) / 2)] + sorted[Math.floor(n / 2)]) / 2,
    p95: sorted[Math.ceil(n * 0.95) - 1],
    timing:
      'ms. CPU includes surface acquisition, encode, submit and present call. Completion also waits for the WebGPU queue callback. Excludes rAF and capture.',
    ...stats,
  };
  await writeFile(join(out, 'view.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report));
} finally {
  await file.close();
  await browser?.close();
}
