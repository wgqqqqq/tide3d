// Verify the saved comparison offline, with hardware-backed contexts.
import assert from 'node:assert/strict';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { launch } from '../browser.mjs';
const root = resolve(process.argv[2] || 'target/lumen-perf');
const browser = await launch();
try {
  const page = await browser.newPage({
    offline: true,
    viewport: { width: 1440, height: 960 },
    reducedMotion: 'reduce',
  });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message.slice(0, 600)));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text().slice(0, 600));
  });
  page.on('request', (r) => {
    if (/^https?:/.test(r.url())) errors.push('Unexpected network request');
  });
  await page.goto(pathToFileURL(join(root, 'Compare.html')).href);
  assert.deepEqual(errors, []);
  for (const i of [1, 2, 3]) {
    await page.keyboard.press(String(i));
    for (const host of ['three', 'web']) {
      await page.locator('[data-host="' + host + '"]').click();
      await page.waitForFunction(() => !document.querySelector('#message').textContent, null, {
        timeout: 30000,
      });
      assert.equal(await page.locator('tbody tr').count(), 3);
      const still = await page.locator('#' + host).screenshot();
      assert(still.length > 30000, 'Empty capture');
      assert.deepEqual(errors, []);
    }
  }
  const compare = page.locator('#compare');
  if (await compare.isVisible()) {
    const rows = page.locator('tbody');
    const current = await rows.textContent();
    await compare.click();
    assert.notEqual(await rows.textContent(), current);
    assert.match(await page.locator('#title').textContent(), /上轮/);
    await compare.click();
    assert.equal(await rows.textContent(), current);
  }
  await page.keyboard.press('Digit3');
  await page.keyboard.press('Space');
  await page.waitForFunction(() => Number(document.querySelector('#fps').textContent) > 0);
  await page.waitForTimeout(1300);
  await page.screenshot({ path: join(root, 'preview.jpg'), type: 'jpeg', quality: 93 });
  await page.keyboard.press('KeyA');
  await page.waitForFunction(() => Number(document.querySelector('#fps').textContent) > 0);
  await page.keyboard.press('Space');
  await page.setViewportSize({ width: 390, height: 840 });
  assert(await page.evaluate(() => document.body.scrollWidth <= innerWidth));
  assert.deepEqual(errors, []);
  console.log('Both renderers, three scenes, live counters and mobile layout passed.');
} finally {
  await browser.close();
}
