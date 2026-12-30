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
  for (const i of [1, 2, 3, 4]) {
    await page.keyboard.press(String(i));
    if (i === 4) {
      assert.equal(await page.locator('h1').textContent(), 'Kinetic');
      const diagnostic = page.locator('#transforms');
      const panel = (await diagnostic.locator('.ab').count()) > 0;
      if (panel) {
        assert(await diagnostic.isVisible());
        assert.match(await diagnostic.textContent(), /JS 循环 → Rust 批量变换/);
      }
      if (await page.locator('#compare').isVisible()) {
        await page.locator('#compare').click();
        assert(await diagnostic.isHidden());
        assert.equal(await page.locator('tbody tr').count(), 3);
        await page.locator('#compare').click();
        if (panel) assert(await diagnostic.isVisible());
      }
    }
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
  await page.keyboard.press('Digit3');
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
  console.log('Both renderers, four scenes, live counters and mobile layout passed.');
  await page.goto(pathToFileURL(join(root, 'Frames.html')).href);
  for (const tab of await page.locator('nav button').all()) {
    await tab.click();
    const replay = (await tab.getAttribute('data-pair')) !== null;
    for (const side of await page.locator('aside button').all()) {
      await side.click();
      if (replay) {
        assert.match(await page.locator('#source').textContent(), /WebGPU.*Metal/);
        assert.match(
          await page.locator('#note').textContent(),
          new RegExp(await side.textContent()),
        );
      }
      await page.evaluate(
        async ([width, height]) => {
          for (const image of document.images) {
            await image.decode();
            if (image.naturalWidth !== width || image.naturalHeight !== height)
              throw Error('Invalid frame');
          }
        },
        replay ? [640, 400] : [1920, 1080],
      );
    }
  }
  assert(await page.evaluate(() => document.body.scrollWidth <= innerWidth));
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.locator('nav button').nth(2).click();
  assert.match(await page.locator('#source').textContent(), /WebGL/);
  const slider = page.locator('input');
  await slider.press('Home');
  assert.equal(await slider.inputValue(), '0');
  await slider.press('End');
  assert.equal(await slider.inputValue(), '1000');
  await slider.dblclick();
  assert.equal(await slider.inputValue(), '500');
  assert.deepEqual(errors, []);
  await page.screenshot({ path: join(root, 'frames-preview.jpg'), type: 'jpeg', quality: 93 });
  console.log('All full-resolution captures and split view passed offline.');
} finally {
  await browser.close();
}
