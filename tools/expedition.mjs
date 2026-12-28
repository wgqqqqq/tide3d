// Build with cargo tide build web, then run node tools/expedition.mjs.
import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { launch } from './compare/browser.mjs';

const files = new Map([
  ['/expedition.html', 'text/html'],
  ['/tide3d.js', 'text/javascript'],
  ['/tide3d_bg.wasm', 'application/wasm'],
]);
const site = createServer(async (req, res) => {
  const type = files.get(req.url);
  if (!type) return res.writeHead(404).end();
  try {
    const data = await readFile('target/web' + req.url);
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
  const out = 'target/expedition/';
  await mkdir(out, { recursive: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));
  page.on('console', (message) => {
    if (message.type() === 'error' || /validation error|device lost/i.test(message.text()))
      errors.push(message.text());
  });
  await page.goto('http://127.0.0.1:' + site.address().port + '/expedition.html');
  const check = async (selector) => {
    await page.waitForSelector(selector + ', #error:not(:empty)', { timeout: 20000 });
    assert.equal(await page.textContent('#error'), '');
    assert.deepEqual(errors, []);
  };
  const shot = (name) => page.screenshot({ path: out + name + '.png' });
  const start = 'canvas[data-ready=true][data-state="0,0"]';
  await check(start);
  const initial = await page.locator('canvas').evaluate((c) => ({ ...c.dataset }));
  assert(Number(initial.instances) > 3000);
  await shot('web');
  await page.keyboard.down('w');
  await page.keyboard.down('Shift');
  await check('#shards i.on');
  await page.keyboard.press('Space');
  await check('#won:not([hidden])');
  await page.keyboard.up('w');
  await page.keyboard.up('Shift');
  assert.equal(await page.textContent('#count'), '6');
  await shot('gate');
  await page.keyboard.press('e');
  await check(start);
  await page.setViewportSize({ width: 390, height: 844 });
  await shot('portrait');
  const d = await page.locator('[data-key=KeyW]').boundingBox();
  await page.mouse.move(d.x + d.width / 2, d.y + d.height / 2);
  await page.mouse.down();
  await check('#shards i.on');
  await page.mouse.up();
  await page.locator('#restart').click();
  await check(start);
  assert.equal(await page.textContent('#count'), '0');
  console.log(JSON.stringify({ browser: browser.version(), initial, collected: 6,
    crossed: true, keyboardReset: true, pointerReset: true, errors }, null, 2));
} finally {
  await browser.close();
  site.close();
}
