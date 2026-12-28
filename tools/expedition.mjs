// Build with cargo tide build web, then run node tools/expedition.mjs.
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { mkdir, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { launch } from './compare/browser.mjs';

const aurora = process.argv.includes('--aurora');
const atoll = !aurora && process.argv.includes('--atoll');
const files = new Map([
  ['/expedition.html', 'text/html'],
  ['/tide3d.js', 'text/javascript'],
  ['/tide3d_bg.wasm', 'application/wasm'],
]);
const site = createServer(async (req, res) => {
  const path = req.url.split("?")[0];
  const type = files.get(path);
  if (!type) return res.writeHead(404).end();
  try {
    const data = await readFile('target/web' + path);
    res.writeHead(200, { 'Content-Type': type }).end(data);
  } catch {
    res.writeHead(404).end();
  }
});
const browser = await launch();
try {
  await new Promise((resolve, reject) =>
    site.once('error', reject).listen(0, '127.0.0.1', resolve),
  );
  const out = aurora ? 'target/aurora/' : atoll ? 'target/atoll/' : 'target/expedition/';
  await mkdir(out, { recursive: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));
  page.on('console', (message) => {
    if (message.type() === 'error' || /validation error|device lost/i.test(message.text()))
      errors.push(message.text());
  });
  if (atoll) {
    // Observe actual Web Audio sources without requiring a microphone.
    await page.addInitScript(() => {
      const original = AudioBufferSourceNode.prototype.start;
      window.played = 0;
      AudioBufferSourceNode.prototype.start = function (...args) {
        if (this.buffer?.numberOfChannels === 2 && this.buffer.getChannelData(0).some(x => x !== 0))
          window.played++;
        return original.apply(this, args);
      };
    });
  }
  const url = 'http://127.0.0.1:' + site.address().port + '/expedition.html' + (aurora ? '?aurora' : atoll ? '?atoll' : '');
  const offline = (aurora || atoll) && process.argv.includes('--offline');
  await page.goto(offline ? pathToFileURL(aurora ? 'target/web/aurora.html' : 'target/web/atoll.html').href : url);
  const check = async (selector) => {
    await page.waitForSelector(selector + ', #error:not(:empty)', { timeout: 20000 });
    assert.equal(await page.textContent('#error'), '');
    assert.deepEqual(errors, []);
  };
  const shot = (name) => page.screenshot({ path: out + name + '.png' });
  const start = 'canvas[data-ready=true][data-state="0,0"]';
  await check(start);
  const initial = await page.locator('canvas').evaluate((c) => ({ ...c.dataset }));
  assert(Number(initial.instances) > (aurora ? 1000 : atoll ? 1700 : 3000));
  if (atoll) {
    await page.click('#audio');
    await check('#audio[aria-pressed=true]');
  }
  await shot('web');
  await page.keyboard.down('w');
  await page.keyboard.down('Shift');
  await check('canvas[data-state]:not([data-state^="0,"])');
  await page.keyboard.press('Space');
  if (atoll) {
    await page.waitForTimeout(180);
    await shot('dive');
  }
  await check('#won:not([hidden])');
  await page.keyboard.up('w');
  await page.keyboard.up('Shift');
  assert.equal(await page.textContent('#count'), '6');
  await shot('gate');
  const audio = {};
  if (atoll) {
    audio.played = await page.evaluate(() => window.played);
    assert(audio.played > 0);
    assert.notEqual(await page.locator('canvas').getAttribute('data-cell'), initial.cell);
    await page.click('#audio');
    await check('#audio[aria-pressed=false]');
  }
  await page.keyboard.press('e');
  await check(start);
  await page.setViewportSize({ width: 390, height: 844 });
  await shot('portrait');
  const d = await page.locator('[data-key=KeyW]').boundingBox();
  await page.mouse.move(d.x + d.width / 2, d.y + d.height / 2);
  await page.mouse.down();
  await check('canvas[data-state]:not([data-state^="0,"])');
  await page.mouse.up();
  await page.locator('#restart').click();
  await check(start);
  assert.equal(await page.textContent('#count'), '0');
  if (atoll) {
    assert.equal(await page.evaluate(() => window.played), audio.played);
    assert.equal(await page.locator('canvas').getAttribute('data-cell'), initial.cell);
  }
  console.log(JSON.stringify({ ...audio, browser: browser.version(), initial, collected: 6,
    crossed: true, keyboardReset: true, pointerReset: true, errors }, null, 2));
} finally {
  await browser.close();
  site.close();
}
