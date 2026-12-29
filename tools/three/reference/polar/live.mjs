// Additional wall-clock Web playthrough on uninstrumented release bundles.
// Launch the static server first. Use separate browser instances and saves.
import { launch } from '../../../compare/browser.mjs';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { out } from './harness.mjs';
import assert from 'node:assert/strict';
const origin = process.argv[2] || 'http://127.0.0.1:47862/';
async function session(pure) {
  const name = pure ? 'three' : 'tide',
    dir = join(out, 'live', name);
  mkdirSync(dir, { recursive: true });
  const browser = await launch(),
    events = [],
    errors = [];
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(new URL(name + '/', origin).href);
    await page.waitForSelector('canvas');
    await page.waitForTimeout(1600);
    const tap = async (k) => {
      await page.keyboard.press(k, { delay: 75 });
      await page.waitForTimeout(100);
    };
    const hold = async (k, duration) => {
      await page.keyboard.down(k);
      await page.waitForTimeout(duration);
      await page.keyboard.up(k);
      await page.waitForTimeout(120);
    };
    const shot = (tag) => page.screenshot({ path: join(dir, tag + '.png') });
    await tap('r');
    const start = Date.now();
    const until = async (t) => page.waitForTimeout(Math.max(0, start + 1000 * t - Date.now()));
    async function check(label) {
      await tap('p');
      const snapshot = await page.evaluate(
        (k) => JSON.parse(localStorage.getItem(k)),
        pure ? 'polar.glasshouse.03' : 'polar-garden-07-v2',
      );
      const s = pure ? snapshot : snapshot?.data;
      assert.ok(s, label + ' save');
      const { tick, stock, heat, heater, mine, storm, outcome } = s;
      events.push({
        label,
        elapsed: (Date.now() - start) / 1000,
        tick,
        stock,
        heat,
        heater,
        mine,
        storm,
        outcome,
      });
      console.log(name, events.at(-1));
      await shot(label);
      return s;
    }
    await hold(pure ? 'a' : 'd', 1500);
    await tap('e');
    const first = await check('start');
    assert.ok(pure ? first.heater : first.mine);
    await until(pure ? 27 : 22);
    await hold(pure ? 'd' : 'a', 2900);
    await tap('e');
    const both = await check('online');
    assert.ok(both.heater && both.mine);
    for (const t of [70, 95, 120, 143, 165]) {
      await until(t);
      if (!pure) await tap('e');
      const state = await check('t' + t);
      assert.ok(state.tick > (t - 15) * 60 && state.heat > 0);
    }
    const last = events.at(-1);
    await page.waitForTimeout(((10800 - last.tick) / 60) * 1000 + 3500);
    await shot('end');
    await tap('r');
    const reset = await check('reset');
    assert.ok(reset.tick < 100 && !reset.heater && !reset.mine);
    assert.deepEqual(errors, []);
  } finally {
    writeFileSync(join(dir, 'log.json'), JSON.stringify({ events, errors }, null, 2) + '\n');
    await browser.close();
  }
}
const result = await Promise.allSettled([session(true), session(false)]);
for (const r of result)
  if (r.status === 'rejected') {
    console.error(r.reason);
    process.exitCode = 1;
  }
