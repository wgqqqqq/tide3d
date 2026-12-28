// Run against a local web build with Playwright and WebGPU.
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const [base, out] = process.argv.slice(2);
const url = new URL('orbit.html', base);
assert(['localhost', '127.0.0.1', '[::1]'].includes(url.hostname));
if (out) await mkdir(out, { recursive: true });
const { chromium } = await import(process.env.PLAYWRIGHT_PATH || 'playwright');
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined });
try {
  const page = await browser.newPage({
    viewport: { width: 1360, height: 820 },
    reducedMotion: 'reduce',
  });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => {
    if (m.type() === 'error' || /validation error|device lost/i.test(m.text()))
      errors.push(m.text());
  });
  const shot = async (name) => {
    if (out) await page.screenshot({ path: join(out, name + '.png') });
  };
  async function stats(total, driven, calls) {
    await page.waitForFunction(
      ([n, mode]) => {
        const d = document.querySelector('#orbit').dataset;
        return d.error || (d.high !== undefined && +d.instances === n && d.driven === String(mode));
      },
      [total, driven],
    );
    const data = await page.locator('#orbit').evaluate((c) => ({ ...c.dataset }));
    assert(!data.error, data.error);
    assert.equal(+data.calls, calls);
    const high = +data.high,
      low = +data.low;
    assert(high > 0 && low >= 0);
    assert(driven ? high + low < total : high === total && low === 0);
    const hud = await page.evaluate(() =>
      ['high', 'low', 'culled', 'batches', 'calls'].map((id) =>
        Number(document.getElementById(id).textContent.replaceAll(',', '')),
      ),
    );
    assert.deepEqual(hud, [high, low, total - high - low, 3, calls]);
    return { total, high, low, calls, uploaded: +data.uploaded, driven };
  }
  await page.goto(url.href);
  const initial = await stats(65536, true, 5);
  assert(initial.low > 0);
  assert.equal(
    await page.evaluate(async () => (await navigator.gpu.requestAdapter()).info.isFallbackAdapter),
    false,
  );
  await shot('orbit');
  await page.click('#source');
  await shot('code');
  for (const [index, file] of ['hello.rs', 'orbit.rs', 'common/orbit.rs'].entries()) {
    await page.selectOption('#file', String(index));
    const source = await readFile(new URL('../examples/' + file, import.meta.url), 'utf8');
    assert.equal(await page.locator('#code').textContent(), source);
  }
  await page.keyboard.press('Escape');
  await page.selectOption('#lod', '0');
  const full = await stats(65536, true, 3);
  assert.equal(full.low, 0);
  assert.equal(full.uploaded, 0);
  await page.selectOption('#population', '4096');
  await stats(4096, true, 3);
  await page.click('#gpu');
  const direct = await stats(4096, false, 3);
  assert(await page.isDisabled('#lod'));
  await page.click('#gpu');
  await page.selectOption('#lod', '64');
  await page.selectOption('#population', '16384');
  await stats(16384, true, 5);
  await page.selectOption('#population', '65536');
  await page.selectOption('#lod', '24');
  await stats(65536, true, 5);
  await page.mouse.move(650, 420);
  await page.mouse.down();
  await page.mouse.move(870, 420, { steps: 6 });
  await page.mouse.up();
  await page.mouse.wheel(0, 320);
  await page.waitForFunction((before) => {
    const d = document.querySelector('canvas').dataset;
    return d.uploaded === '0' && +d.high !== before;
  }, initial.high);
  await page.click('#reset');
  await page.waitForFunction(
    (before) => +document.querySelector('canvas').dataset.high === before,
    initial.high,
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForFunction(() => document.querySelector('canvas').width === 390);
  await page.waitForFunction(
    (before) => +document.querySelector('canvas').dataset.high !== before,
    initial.high,
  );
  const portrait = await stats(65536, true, 5);
  await shot('phone');
  await page.click('#play');
  await page.waitForFunction(() => document.querySelector('#fps').textContent.includes('FPS'));
  await page.click('#play');
  assert.deepEqual(errors, []);
  const result = JSON.stringify({
    chrome: browser.version(),
    initial,
    full,
    direct,
    portrait,
    source: true,
    drag: true,
    reset: true,
    animation: true,
  });
  if (out) await writeFile(join(out, 'orbit.json'), result + '\n');
  console.log(result);
} finally {
  await browser.close();
}
