// Run against a local web build with Playwright and WebGPU.
// node tools/watch-smoke.mjs http://127.0.0.1:8042/
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const base = new URL(process.argv[2]);
assert(['localhost', '127.0.0.1', '[::1]'].includes(base.hostname));
const reef = await readFile(new URL('../examples/data/reef.glb', import.meta.url));
const { chromium } = await import(process.env.PLAYWRIGHT_PATH || 'playwright');
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined });
try {
  const page = await browser.newPage({
    viewport: { width: 1280, height: 800 },
    reducedMotion: 'reduce',
    serviceWorkers: 'block',
  });
  const errors = [];
  page.on('pageerror', (err) => errors.push(String(err)));
  page.on('console', (msg) => {
    // Chromium logs the synthetic 503 for the transient network failure.
    if (
      msg.location().url === new URL('reef.glb', base).href &&
      /Failed to load resource.*503/.test(msg.text())
    )
      return;
    if (msg.type() === 'error' || /validation error|device lost/i.test(msg.text()))
      errors.push(msg.text());
  });
  const responses = [
    { status: 200, etag: '"a"', body: reef },
    { status: 304, etag: '"a"' },
    { status: 200, etag: '"b"', body: Buffer.from('invalid GLB') },
    { status: 304, etag: '"b"' },
    { status: 200, etag: '"a"', body: reef },
    { status: 503, etag: '"a"' },
    { status: 304, etag: '"a"' },
    { status: 200, etag: '"c"', body: reef },
  ];
  const requests = [];
  await page.route(new URL('reef.glb', base).href, async (route) => {
    const index = requests.length;
    const { status, etag, body } = responses[index] ?? { status: 304, etag: '"c"' };
    const request = route.request();
    const info = { method: request.method(), status, etag };
    requests.push(info);
    info.conditional = await request.headerValue('if-none-match');
    if (index === 2) info.after304 = await page.locator('canvas').getAttribute('data-version');
    await route.fulfill({ status, headers: { etag }, contentType: 'model/gltf-binary', body });
  });

  const states = [];
  async function expectState(version, watch) {
    const state = await page.waitForFunction(
      ([version, watch]) => {
        const data = document.querySelector('canvas')?.dataset;
        return data?.version === version && data.watch === watch && { version, watch };
      },
      [String(version), watch],
      { timeout: 20000 },
    );
    states.push(await state.jsonValue());
    await state.dispose();
  }

  await page.goto(new URL('reef.html?watch', base).href);
  await expectState(1, 'ready');
  await expectState(1, 'error');
  await expectState(1, 'ready');
  await expectState(1, 'error');
  await expectState(1, 'ready');
  await expectState(2, 'ready');
  assert.deepEqual(errors, []);
  assert(requests.length >= responses.length);
  assert(requests.every(({ method }) => method === 'GET'));
  // Avoid re-decoding broken bytes until they change. Restoring the original
  // version and recovering from a transient 503 must both clear the error.
  assert.deepEqual(
    requests.slice(1, 8).map((r) => r.conditional),
    ['"a"', '"a"', '"b"', '"b"', '"a"', '"a"', '"a"'],
  );
  assert.equal(requests[2].after304, '1');
  console.log(JSON.stringify({ browser: browser.version(), requests, states }));
} finally {
  await browser.close();
}
