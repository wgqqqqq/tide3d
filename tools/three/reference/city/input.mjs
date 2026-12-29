// Run against the local site built by build.mjs.
import { launch } from '../../../compare/browser.mjs';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import assert from 'node:assert/strict';

const browser = await launch();
const dir = resolve('target/city/results/chrome');
mkdirSync(dir, { recursive: true });
try {
  const page = await browser.newPage({ viewport: { width: 1170, height: 770 } });
  const errors = [];
  page.on('pageerror', (e) => {
    errors.push(e.message);
    console.error(e.message);
  });
  await page.addInitScript(() => {
    if (window.parent === window)
      addEventListener('message', (event) => {
        if (
          event.origin === location.origin &&
          event.data?.city &&
          document.querySelector('iframe')?.contentWindow === event.source
        )
          window.sample = event.data.city;
      });
  });
  await page.goto(process.env.CITY_URL || 'http://127.0.0.1:47866');
  const click = (id) => page.locator('#' + id).click();
  const snap = () => page.evaluate(() => window.sample);
  for (const mode of ['three', 'web']) {
    if (mode === 'web') {
      await page.evaluate(() => {
        delete window.sample;
      });
      await click(mode);
    }
    await page.waitForFunction(() => window.sample?.tick > 10 && !window.sample.closed);
    await page.screenshot({ path: join(dir, mode + '-day.png') });
    await click('closed');
    await page.waitForFunction(() => window.sample.closed);
    await click('zoom');
    await page.waitForFunction(() => window.sample.zoom && window.sample.visible < 100);
    await click('night');
    await page.waitForFunction(() => window.sample.night);
    await click('paused');
    await page.waitForFunction(() => window.sample.paused);
    const pause = await snap();
    await page.waitForTimeout(650);
    assert.equal((await snap()).tick, pause.tick);
    await page.screenshot({ path: join(dir, mode + '-pause.png') });
    await click('paused');
    await page.waitForFunction(() => !window.sample.paused);
    const resumed = await snap();
    assert(resumed.tick - pause.tick < 10);
    await click('zoom');
    await page.waitForFunction(() => !window.sample.zoom && window.sample.visible === 100);
    await page.waitForFunction(() => window.sample.repairs >= 120, null, { timeout: 48000 });
    await click('closed');
    await page.waitForFunction(() => window.sample.won && !window.sample.closed);
    const won = await snap();
    assert(!won.stranded && !won.violations);
    await page.screenshot({ path: join(dir, mode + '-won.png') });
    await click('reset');
    await page.waitForFunction(() => window.sample.reset === 1 && !window.sample.won);
    const restart = await snap();
    assert.equal(restart.repairs, 0);
    assert(!restart.closed && !restart.paused && !restart.night);
    writeFileSync(
      join(dir, mode + '.json'),
      JSON.stringify({ pause, resumed, won, restart }, null, 2) + '\n',
    );
    console.log(mode, pause.tick, resumed.tick, won.delivered, won.repairs, restart.tick);
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
