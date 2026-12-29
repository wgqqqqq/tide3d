// Run against the local site built by build.mjs. Pass --scale to exercise the size selector.
import { launch } from '../../../compare/browser.mjs';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import assert from 'node:assert/strict';

const scale = process.argv.includes('--scale');
const kernel = process.argv.includes('--kernel');
const browser = await launch();
const dir = resolve('target/city/results/chrome');
mkdirSync(dir, { recursive: true });
try {
  const page = await browser.newPage({ viewport: { width: 1170, height: 770 } });
  const errors = [];
  if (scale)
    page.on('console', (m) => {
      if (m.type() === 'error' && !m.location().url.endsWith('/favicon.ico')) {
        errors.push(m.text());
        console.error(m.text());
      }
    });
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
  const url = new URL(process.env.CITY_URL || 'http://127.0.0.1:47866');
  if (kernel) url.searchParams.set('kernel', '1');
  await page.goto(url.href);
  const click = (id) => page.locator('#' + id).click();
  const snap = () => page.evaluate(() => window.sample);
  async function exerciseScale(mode) {
    const rows = [];
    const start = await snap();
    assert.equal(start.count, 100);
    assert.equal(start.visible, 100);
    for (const count of [10000, 100000, 100]) {
      await page.locator('#scale').selectOption(String(count));
      await page.waitForFunction(
        (n) => window.sample?.count === n && window.sample.tick > 10,
        count,
      );
      const full = await snap();
      assert.equal(full.visible, count);
      assert(!full.zoom && !full.paused && !full.closed && !full.reset);
      await click('zoom');
      await page.waitForFunction(() => window.sample.zoom);
      const zoom = await snap();
      assert(count > 100 ? zoom.visible === 100 : zoom.visible < 100);
      await click('paused');
      await page.waitForFunction(() => window.sample.paused);
      const pause = await snap();
      await page.waitForTimeout(420);
      assert.equal((await snap()).tick, pause.tick);
      await click('paused');
      await page.waitForFunction(
        (t) => !window.sample.paused && window.sample.tick > t,
        pause.tick,
      );
      const resumed = await snap();
      await click('zoom');
      await page.waitForFunction(() => !window.sample.zoom);
      const restored = await snap();
      assert.equal(restored.visible, count);
      assert(restored.tick >= resumed.tick);
      await click('reset');
      await page.waitForFunction(() => window.sample.reset === 1);
      const restart = await snap();
      assert.equal(restart.count, count);
      assert.equal(restart.visible, count);
      assert(!restart.zoom && !restart.paused && !restart.closed && !restart.night);
      assert(restart.tick < resumed.tick);
      if (count > 100) {
        assert(full.moving > 0 && resumed.moving > resumed.visible);
        if (mode === 'web') assert(full.retainedScene, 'expected a reusable static scene');
        for (const s of [full, zoom, pause, resumed, restored, restart]) {
          assert.equal(s.submitted, s.visible);
          if (mode === 'web') {
            if (kernel) assert.equal(s.observedTick, s.tick);
            assert.equal(s.summaryBytes, kernel ? (s.tick === 0 ? 0 : (count / 100) * 32) : 72);
            assert.equal(s.poseBytes, 0);
            assert.equal(s.regionInstances, kernel ? 0 : s.visible);
            if (s.regionBatches !== undefined) assert.equal(s.regionBatches, kernel ? 0 : 1);
          }
        }
        // Reset uploads static geometry again. Bound normal frames below
        // even a single 32-bit ID per vehicle, not just a full matrix.
        if (mode === 'web') {
          for (const s of [full, restored])
            assert(s.transferBytes > 0 && s.transferBytes < count * 4);
        }
      }
      rows.push({ full, zoom, pause, resumed, restored, restart });
      console.log(
        mode,
        JSON.stringify({
          count,
          visible: [full.visible, zoom.visible, restored.visible],
          ticks: [pause.tick, resumed.tick, restart.tick],
          regionInstances: full.regionInstances,
          summaryBytes: full.summaryBytes,
          poseBytes: full.poseBytes,
          transferBytes: full.transferBytes,
        }),
      );
      assert.deepEqual(errors, []);
    }
    writeFileSync(
      join(dir, mode + (kernel ? '-kernel' : '') + '-scale.json'),
      JSON.stringify({ start, rows, errors }, null, 2) + '\n',
    );
  }
  for (const mode of ['three', 'web']) {
    if (mode === 'web') {
      await page.evaluate(() => {
        delete window.sample;
      });
      await click(mode);
    }
    await page.waitForFunction(() => window.sample?.tick > 10 && !window.sample.closed);
    if (scale) {
      await exerciseScale(mode);
      continue;
    }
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
