// Replay the shared mission through a real WebGPU canvas and a native log.
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import assert from 'node:assert/strict';
const [base, log, out] = process.argv.slice(2);
const site = new URL(base);
assert(['localhost', '127.0.0.1', '[::1]'].includes(site.hostname));
const record = (await readFile(log, 'utf8')).match(/^TIDE3D_MISSION=(.*)$/m);
assert(record, 'Save output from island --mission-replay');
const native = JSON.parse(record[1]);
if (out) await mkdir(out, { recursive: true });
const { chromium } = await import(process.env.PLAYWRIGHT_PATH || 'playwright');
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined });
const errors = [];
try {
  const desktop = { width: 1280, height: 800 };
  const page = await browser.newPage({ viewport: desktop, hasTouch: true });
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => {
    if (m.type() === 'error' || /validation error|device lost/i.test(m.text()))
      errors.push(m.text());
  });
  const state = () => page.locator('#island').evaluate((el) => ({ ...el.dataset }));
  async function shot(name) {
    await page.waitForFunction(() => document.querySelector('canvas').width === innerWidth);
    if (out) await page.screenshot({ path: join(out, name + '.png') });
  }
  await page.goto(new URL('?mission&verify&cull', site).href);
  await page.waitForSelector('#island[data-ready="true"],#retry:visible');
  assert.deepEqual(errors, []);
  const start = await state();
  assert.equal(start.collected, '0');
  assert.equal(start.culling, 'true');
  assert.equal(await page.locator('#marks span:visible').count(), 3);
  assert.equal(await page.locator('#berth').isVisible(), false);
  await shot('mission');
  await page.setViewportSize({ width: 390, height: 844 });
  await shot('mission-phone');
  await page.tap('#help');
  await page.tap('#instructions button');
  await page.setViewportSize({ width: 844, height: 390 });
  await shot('mission-landscape');
  await page.setViewportSize(desktop);
  await page.click('#replay');
  await page.waitForSelector('#island[data-collected="1"]');
  await page.keyboard.down('ArrowLeft');
  await page.waitForSelector('#island[data-replay="stopped"]');
  await page.keyboard.up('ArrowLeft');
  await page.keyboard.press('r');
  await page.waitForSelector('#island[data-collected="0"]');
  assert.equal((await state()).matrix, start.matrix);
  await page.click('#replay');
  for (let i = 1; i <= 3; i++) {
    await page.waitForSelector('#island[data-collected="' + i + '"]');
    assert.equal(await page.locator('#score .found').count(), i);
    assert.equal(await page.locator('#marks span:visible').count(), 3 - i);
    assert.equal(await page.locator('#berth').isVisible(), i === 3);
    if (i === 3) await shot('mission-return');
  }
  await page.waitForSelector('#island[data-replay="done"]');
  const end = await state();
  await shot('mission-docked');
  const pickups = JSON.parse(end.pickups);
  const ticks = Number(end.ticks);
  assert.equal(end.docked, 'true');
  assert.deepEqual(pickups, native.pickups);
  assert.deepEqual(pickups, [63, 247, 509]);
  assert.equal(ticks, native.ticks);
  const matrix = JSON.parse(end.matrix);
  assert.equal(matrix.length, 16);
  const maxError = Math.max(...matrix.map((v, i) => Math.abs(v - native.matrix[i])));
  assert(maxError <= 1e-5);
  await page.click('#reset');
  await page.waitForSelector('#island[data-collected="0"]');
  await page.click('#switch');
  await page.waitForSelector('#island[data-ready="true"][data-culling="false"]');
  assert.equal(await page.locator('#score').isVisible(), false);
  await page.click('#switch');
  await page.waitForSelector('#island[data-collected="0"][data-culling="false"]');
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify({
      browser: browser.version(),
      adapter: start.adapter,
      culling: start.culling,
      ticks,
      pickups,
      maxError,
      docked: true,
      reset: true,
      interruption: true,
    }),
  );
} finally {
  if (errors.length) console.error(errors);
  await browser.close();
}
