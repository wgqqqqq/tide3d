// Verify a local static Lagoon bundle and, optionally, the Fish starter.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const [base, out, starter] = process.argv.slice(2);
const here = new URL('lagoon.html', base);
for (const addr of [here, starter].filter(Boolean))
  assert(['127.0.0.1', 'localhost', '[::1]'].includes(new URL(addr).hostname));
if (out) await mkdir(out, { recursive: true });
const { chromium } = await import(process.env.PLAYWRIGHT_PATH || 'playwright');
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined });
const errors = [];
function monitor(page) {
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => {
    if (m.type() === 'error' || /validation error|device lost/i.test(m.text()))
      errors.push(m.text());
  });
}
try {
  const page = await browser.newPage({
    viewport: { width: 1360, height: 820 },
    reducedMotion: 'reduce',
  });
  monitor(page);
  let loads = 0;
  page.on('request', (r) => {
    if (r.url().endsWith('/reef.glb')) loads++;
  });
  const state = () => page.locator('#lagoon').evaluate((c) => ({ ...c.dataset }));
  const shot = async (name) => page.screenshot(out ? { path: join(out, name + '.png') } : {});
  await page.goto(here.href);
  await page.waitForSelector('#lagoon[data-visible], #lagoon[data-error]', { timeout: 60000 });
  assert.deepEqual(errors, []);
  await page.waitForFunction(() => document.querySelector('#lagoon').dataset.bytes === '0');
  const first = await state();
  assert.equal(first.driven, 'true');
  assert.equal(loads, 1);
  assert.equal(
    await page.evaluate(async () => (await navigator.gpu.requestAdapter()).info.isFallbackAdapter),
    false,
  );
  assert.deepEqual([first.assets, first.roots, first.hits], ['1', '3', '2']);
  assert.deepEqual(
    [first.total, first.batches, first.calls, first.classified],
    ['1000115', '7', '8', '0'],
  );
  assert(+first.visible > 0 && +first.visible < +first.total);
  const image = async () => page.screenshot({ clip: { x: 320, y: 260, width: 400, height: 240 } });
  const original = await image();
  await shot('lagoon');
  await page.locator('[data-finish="1"]').click();
  await page.waitForFunction(() => document.querySelector('canvas').dataset.uniform === '48');
  const finish = await state();
  assert.equal(finish.classified, '0');
  assert.equal(finish.bytes, '0');
  assert(!(await image()).equals(original), 'Material update must change the rendered fish');
  await shot('metal');
  await page.locator('#sun').press('Home');
  await page.waitForFunction(() => document.querySelector('canvas').dataset.uniform === '304');
  const light = await state();
  assert.equal(light.classified, '0');
  assert.equal(light.bytes, '0');
  await page.click('#reset');
  await page.waitForFunction(() => document.querySelector('canvas').dataset.uniform === '352');
  assert((await image()).equals(original), 'Reset must reproduce the original pixels');
  await page.click('#source');
  for (const [i, file] of ['fish.rs', 'lagoon.rs', 'common/lagoon.rs'].entries()) {
    await page.selectOption('#file', String(3 + i));
    assert.equal(
      await page.textContent('#code'),
      await readFile(new URL('../examples/' + file, import.meta.url), 'utf8'),
    );
  }
  await page.keyboard.press('Escape');
  await page.mouse.move(510, 345);
  await page.mouse.down();
  await page.mouse.move(657, 300, { steps: 4 });
  await page.mouse.up();
  await page.waitForFunction(
    (v) => document.querySelector('canvas').dataset.visible !== v,
    first.visible,
  );
  await page.click('#home');
  await page.waitForFunction(
    (v) => document.querySelector('canvas').dataset.visible === v,
    first.visible,
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForFunction((v) => {
    const c = document.querySelector('canvas');
    return c.width === 390 && c.dataset.visible !== v;
  }, first.visible);
  const phone = await state();
  await shot('portrait');
  await page.click('#play');
  await page.waitForFunction(() => document.querySelector('#fps').textContent.includes('FPS'));
  const moving = await state();
  assert.equal(moving.bytes, '1020');
  assert.equal(moving.classified, '5');
  await page.click('#play');
  await page.close();
  let fish;
  if (starter) {
    const app = await browser.newPage({ viewport: { width: 880, height: 600 } });
    monitor(app);
    await app.goto(starter);
    await app.waitForSelector('canvas[data-ready],canvas[data-error]', { timeout: 60000 });
    fish = await app.locator('canvas').evaluate((c) => ({ ...c.dataset }));
    assert.equal(fish.instances, '5');
    const frame = await app.screenshot(out ? { path: join(out, 'fish.png') } : {});
    await app.waitForTimeout(450);
    assert(!frame.equals(await app.screenshot()));
    await app.close();
    const missing = await browser.newPage();
    await missing.route('**/assets/reef.glb', (r) => r.fulfill({ status: 404 }));
    await missing.goto(starter);
    await missing.waitForSelector('canvas[data-error]');
    assert.match(await missing.textContent('#error'), /reef\.glb.*404/);
    await missing.close();
  }
  assert.deepEqual(errors, []);
  const result = JSON.stringify({
    chrome: browser.version(),
    loads,
    first,
    finish,
    light,
    phone,
    moving,
    fish,
    reset: true,
    source: true,
  });
  if (out) await writeFile(join(out, 'lagoon.json'), result + '\n');
  console.log(result);
} finally {
  await browser.close();
}
