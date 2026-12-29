// Run from the repository root. Only Playwright's keyboard drives the release build.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { launch } from '../../../compare/browser.mjs';
import { frameDiff } from '../capture-run.mjs';
import { publish, root } from './compiler.mjs';

const out = resolve(process.env.RELAY_OUT || 'target/relay', 'live');
const origin = 'http://127.0.0.1/';
const files = {
  '/': ['index.html', 'text/html'],
  '/game.js': ['game.js', 'text/javascript'],
  '/backend.js': ['backend.js', 'text/javascript'],
  '/backend_bg.wasm': ['backend_bg.wasm', 'application/wasm'],
};
function check({ x, lit, cells, uses }, min, max, on) {
  assert.ok(x >= min && x <= max, `x=${x}, expected [${min}, ${max}]`);
  assert.deepEqual({ lit, cells, uses }, { lit: on, cells: Number(!on), uses: Number(on) });
}

async function play(browser, images, id) {
  const dir = join(out, id);
  const buildId = await publish(join(root, id + '.ts'), join(dir, 'web'));
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const report = {
    id,
    buildId,
    browser: browser.version(),
    states: {},
    frames: {},
    errors: [],
    ok: false,
  };
  page.on('pageerror', (e) => report.errors.push(e.message));
  try {
    await page.route(origin + '**', (r) => {
      const file = files[new URL(r.request().url()).pathname];
      return file
        ? r.fulfill({ path: join(dir, 'web', file[0]), contentType: file[1] })
        : r.fulfill({ status: 404 });
    });
    async function load(reload = false) {
      if (reload) await page.reload();
      else await page.goto(origin);
      await page.waitForSelector('canvas');
      await page.waitForTimeout(900);
    }
    const slot = () => page.evaluate(() => JSON.parse(localStorage.getItem('relay.23.v2')));
    async function press(keys, ms = 80) {
      await page.keyboard.press(keys, { delay: ms });
      await page.waitForTimeout(160);
    }
    const png = (name) => join(dir, name + '.png');
    const shot = (name) => page.screenshot({ path: png(name) });
    // Compare screenshots on a separate blank page. Small settling differences are fine.
    async function compare(a, b, same) {
      const diff = await frameDiff(images, png(a), png(b));
      report.frames[a + '-' + b] = diff;
      assert.ok(same ? diff.pctOver16 < 0.1 : diff.pctOver16 > 1, a + ' vs ' + b);
    }
    async function record(name, keys = 'p') {
      await press(keys);
      const state = (await slot())?.data;
      report.states[name] = state;
      console.log(id, name, JSON.stringify(state));
      await shot(name);
      return state;
    }
    await load();
    assert.equal(await slot(), null);
    check(await record('start'), -2, -2, false);
    await press('d', 1100);
    const wall = await record('wall');
    check(wall, 0.63, 0.661, false);
    // E and P overlap in real time. This does not prescribe a particular simulation tick.
    const saved = await record('saved', 'e+p');
    check(saved, wall.x - 1e-5, wall.x + 1e-5, true);
    await compare('wall', 'saved', false);

    await load(true);
    // A stale slot alone could mask a failed load. Compare the screen before any input.
    await shot('restored');
    report.states.restored = (await slot()).data;
    assert.deepEqual(report.states.restored, saved);
    await compare('saved', 'restored', true);
    await press('a', 1300);
    check(await record('away'), -3.661, -3.63, true);

    // Inspect reset before any subsequent P can overwrite a stale checkpoint.
    const reset = await record('reset', 'r');
    if (reset !== null) check(reset, -2, -2, false);
    await compare('start', 'reset', true);
    await load(true);
    check(await record('fresh'), -2, -2, false);
    await compare('start', 'fresh', true);
    assert.deepEqual(report.errors, []);
    report.ok = true;
    console.log(id, 'PASS', buildId, JSON.stringify(report.frames));
  } catch (error) {
    report.error = String(error);
    throw error;
  } finally {
    writeFileSync(join(dir, 'live.json'), JSON.stringify(report, null, 2) + '\n');
    await page.close();
  }
}

const browser = await launch();
try {
  const images = await browser.newPage();
  for (const id of ['one', 'two', 'three']) {
    try {
      await play(browser, images, id);
    } catch (error) {
      console.error(id, error);
      process.exitCode = 1;
    }
  }
} finally {
  await browser.close();
}
