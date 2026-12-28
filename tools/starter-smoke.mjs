// Run against cargo tide web PATH. Exercise the generated package on a high-DPI screen.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
const [base, out] = process.argv.slice(2);
const url = new URL(base);
assert(['localhost', '127.0.0.1', '[::1]'].includes(url.hostname));
if (out) await mkdir(out, { recursive: true });
const { chromium } = await import(process.env.PLAYWRIGHT_PATH || 'playwright');
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined });
const errors = [];
try {
  const page = await browser.newPage({
    viewport: { width: 600, height: 400 },
    deviceScaleFactor: 2,
  });
  page.on('console', (m) => {
    if (m.type() === 'error' || /validation error|device lost/i.test(m.text()))
      errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(String(e)));
  const canvas = page.locator('canvas');
  async function ready() {
    await page.goto(url.href);
    await page.waitForSelector('canvas[data-ready],canvas[data-error]');
    const data = await canvas.evaluate((c) => ({ ...c.dataset }));
    assert(!data.error, data.error);
    assert.equal(+data.instances, 1);
  }
  async function dimensions(w, h) {
    await page.waitForFunction(
      ([w, h]) => {
        const c = document.querySelector('canvas');
        return c.width === 2 * w && c.height === 2 * h;
      },
      [w, h],
    );
    await page.evaluate(
      () =>
        new Promise((resolve) => {
          let frames = 8;
          function frame() {
            if (--frames) requestAnimationFrame(frame);
            else resolve();
          }
          requestAnimationFrame(frame);
        }),
    );
    assert.deepEqual(
      await canvas.evaluate((c) => [c.clientWidth, c.clientHeight, c.width, c.height]),
      [w, h, 2 * w, 2 * h],
    );
  }
  await ready();
  await dimensions(600, 400);
  const first = await page.screenshot(out ? { path: join(out, 'starter.png') } : {});
  await dimensions(600, 400);
  assert(!first.equals(await page.screenshot()), 'Cube should rotate');
  await page.setViewportSize({ width: 320, height: 450 });
  await dimensions(320, 450);
  // Remove both CSS dimensions. The intrinsic 300x150 layout must not grow each frame.
  await page.route(url.href, async (route) => {
    const original = await route.fetch();
    const body = (await original.text()).replace(/<style>[\s\S]*?<\/style>/, '');
    await route.fulfill({ response: original, body });
  });
  await ready();
  await dimensions(300, 150);
  await canvas.evaluate((c) => c.remove());
  await page.waitForTimeout(100);
  assert.deepEqual(errors, []);
  const report = JSON.stringify({
    chrome: browser.version(),
    dpr: 2,
    animation: true,
    resize: true,
    bareCanvas: [300, 150],
    detach: true,
  });
  if (out) await writeFile(join(out, 'starter.json'), report + '\n');
  console.log(report);
} finally {
  await browser.close();
}
