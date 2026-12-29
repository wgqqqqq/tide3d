// Run the normal release for a full minute. Keep the wall clock and browser
// keyboard intact. Screenshots are for review, timing-sensitive scores can vary.
import { launch } from '../../../compare/browser.mjs';
import { out } from './build.mjs';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

import { setTimeout as delay } from 'node:timers/promises';
import { createHash } from 'node:crypto';
const repo = process.cwd();
const mime = {
  '/': ['index.html', 'text/html'],
  '/game.js': ['game.js', 'text/javascript'],
  '/backend.js': ['backend.js', 'text/javascript'],
  '/backend_bg.wasm': ['backend_bg.wasm', 'application/wasm'],
};
const origin = 'http://127.0.0.1';
async function play(name) {
  const readme = join(
    repo,
    name === 'three'
      ? 'tools/three/reference/rift/vanilla/README.md'
      : 'examples/rift-rush/README.md',
  );
  const win = JSON.parse(/^WIN=(\[.*\])$/m.exec(readFileSync(readme, 'utf8'))[1]);
  const release = join(out, 'live', name, 'release');
  const folder = join(out, 'realtime', name);
  mkdirSync(folder, { recursive: true });
  const report = {
    name,
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 1,
    policy:
      'Wall-clock from keyboard G dispatch. Target ms = 1000 * WIN / 60. Key held 95 ms. PNG captures and browser diagnostics only. No in-page inspection or clock control.',
    files: {},
    errors: [],
    keys: [],
    captures: [],
  };
  let browser;
  try {
    browser = await launch();
    report.version = browser.version();
    const page = await browser.newPage({ viewport: report.viewport, deviceScaleFactor: 1 });
    page.on('pageerror', (e) => report.errors.push(e.stack || e.message));
    page.on('console', (m) => {
      if (m.type() === 'error') report.errors.push(m.text());
    });
    page.on('crash', () => report.errors.push('page crashed'));
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === '/favicon.ico') return route.fulfill({ status: 204 });
      const file = Object.hasOwn(mime, url.pathname) ? mime[url.pathname] : null;
      if (!file) return route.fulfill({ status: 404 });
      const body = readFileSync(join(release, file[0]));
      report.files[file[0]] = createHash('sha256').update(body).digest('hex');
      return route.fulfill({ body, contentType: file[1] });
    });
    await page.goto(origin + '/');
    await page.waitForSelector('canvas:visible');
    await delay(1800);
    await page.screenshot({ path: join(folder, 'ready.png') });
    const start = performance.now();
    report.started = new Date().toISOString();
    const now = () => Math.round(performance.now() - start);
    const until = (ms) => delay(Math.max(0, ms - now()));
    async function press(key, targetMs) {
      await until(targetMs);
      const event = { key, targetMs, dispatchMs: now() };
      await page.keyboard.down(key.toLowerCase());
      event.ackMs = now();
      await delay(95);
      await page.keyboard.up(key.toLowerCase());
      event.upAckMs = now();
      report.keys.push(event);
    }
    async function capture(label, ms) {
      await until(ms);
      const item = { label, atMs: now() };
      await page.screenshot({ path: join(folder, label + '.png') });
      item.endMs = now();
      report.captures.push(item);
      console.log(name, item);
    }
    console.log(name, report.started, report.version);
    const actions = [[0, 'G'], ...win, [917, 'P']].sort((a, b) => a[0] - b[0]);
    await Promise.all([
      (async () => {
        for (const [tick, key] of actions) await press(key, Math.round((tick * 1000) / 60));
      })(),
      (async () => {
        for (const [label, ms] of [
          ['saved', 15550],
          ['stage2', 30500],
          ['stage3', 47000],
          ['finish', 61600],
          ['settled', 65000],
        ])
          await capture(label, ms);
      })(),
    ]);
    await press('R', 66000);
    await capture('reset', 66900);
  } catch (e) {
    report.errors.push(String(e));
    console.error(name, e);
    process.exitCode = 1;
  } finally {
    writeFileSync(join(folder, 'result.json'), JSON.stringify(report, null, 2) + '\n');
    await browser?.close();
    if (report.errors.length) process.exitCode = 1;
  }
}
await Promise.all(['three', 'web'].map(play));
// This CLI has no further work. Some Playwright builds retain timers after
// two simultaneous Chrome launches even when both browsers have closed.
process.exit(process.exitCode ?? 0);
