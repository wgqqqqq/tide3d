// Run after complex-report or relay-pack. Check the standalone files with no server.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { launch } from './browser.mjs';
const game = process.argv.includes('--relay');
const browser = await launch();
try {
  const page = await browser.newPage({
    viewport: { width: game ? 1280 : 1460, height: game ? 760 : 1150 },
  });
  const faults = [];
  page.on('pageerror', (e) => faults.push(e.message.slice(0, 250)));
  page.on('console', (m) => {
    if (m.type() === 'error') faults.push(m.text().slice(0, 250));
  });
  page.on('request', (req) => {
    if (/^https?:/.test(req.url())) faults.push('Network request: ' + req.url());
  });
  await page.goto(
    pathToFileURL(resolve(game ? 'target/relay.html' : 'target/complex/report.html')).href,
  );
  const shot = (name) => page.screenshot({ path: 'target/' + name + '.png', fullPage: true });
  const fits = async () =>
    assert(await page.evaluate(() => document.body.scrollWidth <= innerWidth));
  if (game) {
    await page.waitForSelector('canvas[data-ready],#error:not(:empty)');
    assert.equal(await page.locator('#error').textContent(), '');
    await shot('relay');
    await page.click('#go');
    const waitState = (col, value) =>
      page.waitForFunction(
        ([i, val]) => +document.querySelector('canvas').dataset.state.split(',')[i] >= val,
        [col, value],
      );
    await waitState(2, 1);
    await page.keyboard.down('a');
    await page.waitForTimeout(480);
    await page.keyboard.up('a');
    await shot('relay-drive');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() =>
      document.querySelector('canvas').dataset.state.startsWith('0,0,0,12,0'),
    );
    await page.setViewportSize({ width: 844, height: 390 });
    await fits();
    await page.locator('[data-key=KeyW]').click();
    await waitState(1, 1);
    await shot('relay-touch');
    console.log('Relay: standalone WebGPU, start, pickup, steering, reset and on-screen controls');
  } else {
    const ready = () =>
      page.evaluate(() =>
        Promise.all([...document.querySelectorAll('article img')].map((i) => i.decode())),
      );
    assert.equal(await page.locator('article').count(), 12);
    await ready();
    await shot('complex/overview');
    for (const text of ['90', '420', '221', 'CPU', 'P95', 'P50']) {
      await page.getByRole('button', { name: text, exact: true }).click();
      await ready();
    }
    await page.locator('article button').nth(7).click();
    await page.locator('#platform').selectOption('ios');
    await page.locator('#split').press('ArrowRight');
    assert((await page.locator('#device').textContent()).includes('蒙皮'));
    await page.keyboard.press('Escape');
    await page.setViewportSize({ width: 390, height: 844 });
    await fits();
    await page.locator('article button').last().click();
    await fits();
    console.log('Report: 36 captures, 3 timing modes, split view and narrow layout');
  }
  assert.deepEqual(faults, []);
} finally {
  await browser.close();
}
