import { serve } from './serve.mjs';
import { mkdir } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { launch } from './browser.mjs';
const browser = await launch();
const server = await serve();
const out = 'target/compare-results/';
const errors = [];
try {
  await mkdir(out, { recursive: true });
  const page = await browser.newPage({ viewport: { width: 1360, height: 944 } });
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => {
    if (m.type() === 'error' || /validation error|device lost/i.test(m.text()))
      errors.push(m.text());
  });
  const ready = async () => {
    await page.waitForSelector('body[data-ready], #error:not([hidden])', { timeout: 45000 });
    assert.equal(await page.locator('#error').textContent(), '');
    await page.waitForFunction(() => document.body.scrollWidth <= innerWidth);
    assert.deepEqual(errors, []);
  };
  const shot = async (f) => page.screenshot({ path: out + f + '.png', fullPage: true });
  await page.goto(server.url);
  await ready();
  await shot('comparison');
  assert.equal(await page.locator('#measure tr').count(), 2);
  await page.click('#play');
  await page.waitForFunction(() => +document.body.dataset.tick > 235);
  await page.click('#play');
  await page.click('#reset');
  assert.equal(await page.getAttribute('body', 'data-tick'), '228');
  await page.click('[data-src=rs]');
  await page.waitForSelector('dialog[open] pre');
  assert.match(await page.textContent('pre'), /add_instances/);
  await page.keyboard.press('Escape');
  {
    await page.click('#images');
    assert.equal(await page.locator('#stills img').count(), 3);
    await page.waitForFunction(() =>
      Array.from(document.querySelectorAll('#stills img')).every((i) => i.naturalWidth === 768),
    );
    await shot('difference');
    await page.click('#close');
  }
  await page.click('#method');
  assert.match(await page.textContent('pre'), /Wasm/);
  await page.click('#close');
  await page.click('#geometry_cube');
  await ready();
  await page.locator('#timeline').press('End');
  assert.equal(await page.getAttribute('body', 'data-tick'), '720');
  await page.click('#reset');
  await shot('cube');
  await page.setViewportSize({ width: 390, height: 844 });
  await shot('portrait');
  await page.click('#instancing_raycast');
  await ready();
  const box = await page.locator('#js').boundingBox();
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
  assert.equal(await page.textContent('#summary'), '命中实例 #0');
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.68, box.y + box.height * 0.6, { steps: 8 });
  await page.mouse.up();
  assert.doesNotMatch(await page.textContent('#summary'), /差异/);
  await shot('pick');
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify({
      chrome: browser.version(),
      desktop: true,
      portrait: true,
      code: true,
      timeline: true,
      orbit: true,
      centerHit: 0,
    }),
  );
} finally {
  await browser.close();
  server.close();
}
