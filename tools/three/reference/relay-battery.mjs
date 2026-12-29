import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { launch } from '../../compare/browser.mjs';
import { serve } from '../serve.mjs';
import { publish, strict } from './relay/compiler.mjs';

const entry = 'tools/three/reference/relay-battery.ts';
const diagnostics = strict(entry);
if (diagnostics) throw Error(diagnostics);
const out = resolve('target/relay-battery');
const buildId = await publish(entry, out);
copyFileSync(join(out, 'game.js'), join(out, 'battery.js'));
writeFileSync(join(out, 'manifest.json'), JSON.stringify({ cases: [{ name: 'battery' }] }));
execFileSync(process.env.TIDE_JS_BIN || 'target/release/tide-js', [out], { stdio: 'inherit' });
const host = process.platform === 'darwin' ? 'macos' : process.platform;
const path = join(out, 'results', host, 'battery');
const { backend, adapter, probe } = JSON.parse(readFileSync(path + '.json'));
const idle = [true, 1, 0, 'idle'],
  reserved = [true, 0, 0, 'reserved'];
const built = [true, 0, 1, 'idle'],
  complete = [true, 0, 0, 'complete'];
const expected = [
  idle,
  reserved,
  idle,
  built,
  built,
  built,
  idle,
  idle,
  reserved,
  complete,
  complete,
];
assert.deepEqual(probe, expected);

function pixels(data) {
  let marker = 0,
    relay = 0;
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i],
      g = data[i + 1],
      b = data[i + 2];
    if (r > 180 && g < 60 && b < 60) marker++;
    if (r < 60 && g > 180 && b > 180) relay++;
  }
  return { marker, relay };
}
const native = [pixels(readFileSync(path + '-5.rgba')), pixels(readFileSync(path + '.rgba'))];
const browser = await launch();
const server = await serve(out);
try {
  const page = await browser.newPage({ viewport: { width: 640, height: 400 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => {
    if (m.type() === 'error' || /validation error/i.test(m.text())) errors.push(m.text());
  });
  await page.addInitScript(() => {
    globalThis.__holdRelay = true;
  });
  await page.goto(server.url);
  async function shot(n) {
    await page.waitForFunction((n) => globalThis.__tideReplayProbe?.length === n, n, {
      timeout: 15000,
    });
    const png = await page.screenshot({ path: join(out, 'web-' + n + '.png') });
    const rgba = await page.evaluate(async (src) => {
      const img = new Image();
      img.src = 'data:image/png;base64,' + src;
      await img.decode();
      const canvas = document.createElement('canvas');
      canvas.width = img.width;
      canvas.height = img.height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0);
      const data = ctx.getImageData(0, 0, img.width, img.height).data;
      const chunks = [];
      for (let i = 0; i < data.length; i += 16384)
        chunks.push(String.fromCharCode(...data.subarray(i, i + 16384)));
      return btoa(chunks.join(''));
    }, png.toString('base64'));
    return pixels(Buffer.from(rgba, 'base64'));
  }
  const before = await shot(6);
  await page.evaluate(() => {
    globalThis.__holdRelay = false;
  });
  const web = [before, await shot(expected.length)];
  assert.deepEqual(errors, []);
  assert.deepEqual(await page.evaluate(() => globalThis.__tideReplayProbe), expected);
  const report = { buildId, backend, adapter, browser: browser.version(), probe, native, web };
  console.log(report);
  for (const [first, last] of [native, web]) {
    assert.ok(first.marker > 1000 && last.marker > 1000 && first.relay > 1000);
    assert.equal(last.relay, 0);
  }
  writeFileSync(join(out, 'summary.json'), JSON.stringify(report, null, 2) + '\n');
} finally {
  server.close();
  await browser.close();
}
