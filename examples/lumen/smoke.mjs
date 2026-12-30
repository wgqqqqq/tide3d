import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { launch } from '../../tools/compare/browser.mjs';

const root = resolve(process.argv[2] || 'target/lumen');
const browser = await launch();
try {
  const page = await browser.newPage({
    viewport: { width: 960, height: 540 },
    offline: true,
    reducedMotion: 'reduce',
  });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  page.on('request', (r) => {
    if (/^https?:/.test(r.url())) errors.push('Unexpected network request');
  });
  await page.goto(pathToFileURL(resolve(root, 'LUMEN.html')).href);
  await page.locator('#hud').waitFor({ timeout: 10000 });
  assert(await page.locator('#view').isVisible(), 'Expected a live WebGPU canvas');
  const key = (k) => page.keyboard.press(k);
  const frame = async () => {
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
    );
    return page.screenshot();
  };
  const frames = [];
  for (const i of [0, 1, 2]) {
    await page.locator('.chapter').nth(i).click();
    assert.equal(await page.locator('#part').textContent(), '0' + (i + 1));
    await key('h');
    await page.waitForFunction(() => document.getElementById('hud').inert);
    const still = await frame();
    assert(still.length > 12000, 'Unexpectedly empty scene');
    assert(!frames.some((f) => f.equals(still)), 'Two chapters rendered the same frame');
    frames.push(still);
    await page.mouse.move(300, 215);
    await page.mouse.down();
    await page.mouse.move(505, 280, { steps: 4 });
    await page.mouse.up();
    assert(!still.equals(await frame()), 'No response to camera drag');
    await page.mouse.click(320, 240);
  }
  await key('ArrowRight');
  assert.equal(await page.locator('#part').textContent(), '01');
  await key('Space');
  await page.waitForFunction(
    () => Number(document.querySelector('.chapter').style.getPropertyValue('--elapsed')) > 0.02,
  );
  await key('Space');
  await page.setViewportSize({ width: 390, height: 844 });
  for (const button of await page.locator('button:visible').all()) {
    const rect = await button.boundingBox();
    assert(
      rect &&
        rect.x >= 0 &&
        rect.x + rect.width <= 390 &&
        rect.y >= 0 &&
        rect.y + rect.height <= 844,
    );
  }
  assert.deepEqual(errors, []);
  console.log('LUMEN · offline WebGPU · 3 chapters, drag, playback, portrait');
} finally {
  await browser.close();
}
