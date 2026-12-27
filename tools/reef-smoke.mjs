// Requires Playwright, a local web build and hardware WebGPU.
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import assert from 'node:assert/strict';
const [base, out] = process.argv.slice(2);
const url = new URL(base);
assert(['localhost', '127.0.0.1', '[::1]'].includes(url.hostname));
if (out) await mkdir(out, { recursive: true });
const { chromium } = await import(process.env.PLAYWRIGHT_PATH || 'playwright');
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined });
const errors = [];
try {
  const page = await browser.newPage({
    viewport: { width: 1280, height: 800 },
    reducedMotion: 'reduce',
  });
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => {
    if (m.type() === 'error' || /validation error|device lost/i.test(m.text()))
      errors.push(m.text());
  });
  await page.goto(new URL('reef.html', url).href);
  await page.waitForFunction(
    () =>
      !document.querySelector('section').hidden ||
      document.querySelector('#progress').textContent.includes('失败'),
  );
  assert.deepEqual(errors, []);
  const info = await page.textContent('#info');
  assert.match(info, /14,784/);
  const gpu = await page.evaluate(
    async () => (await navigator.gpu.requestAdapter()).info.isFallbackAdapter,
  );
  assert.equal(gpu, false);
  const bar = page.locator('#position');
  async function seek(t) {
    await bar.evaluate((el, t) => {
      el.value = String(t);
      el.dispatchEvent(new Event('input'));
    }, t);
    await page.waitForFunction(
      (t) => document.querySelector('#timer').textContent === t.toFixed(2),
      t,
    );
  }
  async function capture(name) {
    const shot = await page.screenshot();
    if (out) await writeFile(join(out, name + '.png'), shot);
    // Compute area and x centroid of the orange parts of the model.
    return page.evaluate(async (encoded) => {
      const bytes = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0));
      const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
      const canvas = new OffscreenCanvas(320, 200),
        ctx = canvas.getContext('2d');
      ctx.drawImage(bmp, 0, 0, 320, 200);
      bmp.close();
      const pixels = ctx.getImageData(0, 0, 320, 200).data;
      let area = 0,
        center = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        const [r, g, b] = pixels.subarray(i, i + 3);
        if (r > 95 && r > g * 1.35 && g > b * 1.5) {
          area++;
          center += (i / 4) % 320;
        }
      }
      return { area, center: center / area };
    }, shot.toString('base64'));
  }
  const first = await capture('reef');
  await seek(0.37);
  const second = await capture('reef-pose');
  assert(first.area > 900 && second.area > 900, JSON.stringify({ first, second }));
  assert(Math.abs(first.center - second.center) > 0.12 || Math.abs(first.area - second.area) > 30);
  await page.mouse.move(520, 420);
  await page.mouse.down();
  await page.mouse.move(665, 390, { steps: 6 });
  await page.mouse.up();
  await page.mouse.wheel(0, 160);
  const orbit = await capture('reef-orbit');
  assert(Math.abs(orbit.area - second.area) > 100);
  await page.click('#home');
  await page.click('#speed');
  assert.equal(await page.textContent('#speed'), '2×');
  await page.click('#play');
  await page.waitForFunction(() => Number(document.querySelector('#timer').textContent) > 0.42);
  await page.click('#play');
  await seek(0);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForFunction(() => document.querySelector('canvas').width === 390);
  const mobile = await capture('reef-phone');
  assert(mobile.area > 300);
  await page.locator('header a').click();
  await page.waitForSelector('#island[data-ready=true]');
  await page.locator('.reef-link').click();
  await page.waitForSelector('#play:visible');
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ browser: browser.version(), info, first, second, orbit, mobile }));
} finally {
  if (errors.length) console.error(errors);
  await browser.close();
}
