// Exercise each published game in a fresh browser. Observe only screenshots,
// browser diagnostics and opaque localStorage entries, without a replay probe.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch } from '../../../compare/browser.mjs';
import { out, publish } from './build.mjs';

const origin = 'http://127.0.0.1';
const files = {
  '/': ['index.html', 'text/html'],
  '/game.js': ['game.js', 'text/javascript'],
  '/backend.js': ['backend.js', 'text/javascript'],
  '/backend_bg.wasm': ['backend_bg.wasm', 'application/wasm'],
};

async function play(host) {
  const pure = host === 'three';
  const dir = join(out, 'live', host);
  const release = join(dir, 'release');
  mkdirSync(dir, { recursive: true });
  const viewport = { width: 1280, height: 800 };
  const report = {
    host,
    viewport,
    deviceScaleFactor: 1,
    steps: [],
    storage: {},
    errors: [],
    ok: false,
    scope:
      'Keyboard smoke test and page reload. Inspect PNGs for gameplay and HUD. No tick, audio or process restart checks.',
  };
  let browser;
  try {
    report.buildId = await publish(pure, release);
    browser = await launch();
    report.browser = browser.version();
    const page = await browser.newPage({ viewport, deviceScaleFactor: 1 });
    page.on('pageerror', (e) => report.errors.push(e.stack || e.message));
    page.on('console', (m) => {
      if (m.type() === 'error') report.errors.push(m.text());
    });
    page.on('crash', () => report.errors.push('Page crashed'));
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === '/favicon.ico') return route.fulfill({ status: 204 });
      const file = files[url.pathname];
      return file
        ? route.fulfill({ path: join(release, file[0]), contentType: file[1] })
        : route.fulfill({ status: 404 });
    });

    const start = Date.now();
    const frames = {};
    const { storage, steps } = report;
    async function record(name, action, settle = 200) {
      const step = { name, action, atMs: Date.now() - start };
      steps.push(step);
      if (action === 'open' || action === 'reload') {
        if (action === 'open') await page.goto(origin + '/');
        else await page.reload();
        await page.waitForSelector('canvas:visible');
      } else if (action !== 'wait') {
        await page.keyboard.press(action, { delay: 120 });
      }
      await page.waitForTimeout(settle);
      const { origins } = await page.context().storageState();
      const items = origins.find((entry) => entry.origin === origin)?.localStorage ?? [];
      storage[name] = Object.fromEntries(items.map(({ name, value }) => [name, value]));
      step.captureMs = Date.now() - start;
      frames[name] = await page.screenshot({ path: join(dir, name + '.png') });
    }

    await record('hero', 'open', 1200);
    await record('start', 'g', 400);
    await record('left', 'a', 400);
    await record('center', 'd', 400);
    await record('shield', 'e', 100);
    await record('saved', 'p', 120);
    await record('paused', 'g');
    await record('still', 'wait', 500);
    await record('restored', 'reload', 1200);
    await record('moving', 'g', 450);
    await record('reset', 'r', 350);
    await record('fresh', 'reload', 1200);

    // A restart may remove a slot or replace it with an initial save.
    const changed = Object.keys(storage.saved).filter(
      (key) => storage.saved[key] !== storage.shield[key],
    );
    report.changedKeys = changed;
    assert.deepEqual(report.errors, []);
    assert.ok(changed.length, 'P did not write a new localStorage value');
    assert.ok(
      changed.some(
        (key) =>
          ['paused', 'still', 'restored'].every((s) => storage[s][key] === storage.saved[key]) &&
          ['reset', 'fresh'].every((s) => storage[s][key] !== storage.saved[key]),
      ),
      'No saved value survived reload and changed on reset',
    );
    for (const [a, b] of [
      ['hero', 'start'],
      ['restored', 'moving'],
      ['moving', 'reset'],
    ])
      assert.ok(!frames[a].equals(frames[b]), 'Unchanged screen from ' + a + ' to ' + b);
    report.ok = true;
    console.log(host, 'PASS', report.buildId, changed, dir);
  } catch (error) {
    report.error = String(error);
    throw error;
  } finally {
    writeFileSync(join(dir, 'result.json'), JSON.stringify(report, null, 2) + '\n');
    await browser?.close();
  }
}

for (const host of process.argv.length > 2 ? process.argv.slice(2) : ['three', 'web']) {
  assert.ok(['three', 'web'].includes(host));
  try {
    await play(host);
  } catch (error) {
    console.error(host, error);
    process.exitCode = 1;
  }
}
