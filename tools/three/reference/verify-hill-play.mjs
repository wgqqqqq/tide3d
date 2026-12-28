// Validate a full timed stage in the real desktop window or WebGPU page.
// The input pilot is linked into this build only. No upstream JS is distributed.
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { buildHill, desktopBin, serveHill } from './hill-play.mjs';
import { launch } from '../../compare/browser.mjs';
import { png } from '../../compare/frame-metrics.mjs';

const labels = [
  'loading',
  'menu',
  'countdown',
  'driving',
  'paused',
  'resume',
  'muted',
  'split1',
  'split2',
  'split3',
  'finish',
  'restart',
  'back',
  'returned',
];
const [mode, repo = process.env.TIDE_HILL_DIR || '../hillclimb', speed = 'realtime'] =
  process.argv.slice(2);
assert(
  ['web', 'macos'].includes(mode) && ['fast', 'realtime'].includes(speed),
  'Usage: node tools/three/reference/verify-hill-play.mjs web|macos [local-checkout] [fast|realtime]',
);
const root = resolve(process.env.TIDE_RACE_OUT || 'target/reference/hill/verification');
await mkdir(root, { recursive: true });
const dir = await mkdtemp(join(root, mode + '-'));
const frames = join(dir, 'frames');
await mkdir(frames);
console.log('Local verification:', dir);
const meta = await buildHill(repo, dir, speed);
const records = {};
if (mode === 'web') {
  const { url, server } = await serveHill(dir);
  let browser;
  try {
    browser = await launch();
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors = [];
    page.on('pageerror', (e) => {
      errors.push(String(e));
      console.error(String(e).slice(0, 350));
    });
    page.on('console', (m) => {
      if (m.type() === 'error' || m.type() === 'warning') console.warn(m.text().slice(0, 220));
    });
    await page.goto(url);
    for (const label of labels) {
      await page.waitForFunction((tag) => globalThis.__tideReplayProbe?.capture === tag, label, {
        timeout: 115000,
        polling: 50,
      });
      const record = await page.evaluate(() => ({
        state: globalThis.__tideReplayProbe,
        size: [document.querySelector('canvas').width, document.querySelector('canvas').height],
      }));
      record.backend = 'WebGPU';
      records[label] = record;
      await writeFile(join(frames, label + '.json'), JSON.stringify(record, null, 2));
      await page.screenshot({ path: join(frames, label + '.png') });
      console.log(label, record.state.time, record.state.audio.ready);
      if (label === 'menu' || label === 'finish') await page.mouse.click(256, 512);
      if (label === 'driving' || label === 'restart') await page.mouse.click(1212, 64);
      if (label === 'paused') await page.keyboard.press('Enter');
      if (label === 'resume' || label === 'muted') await page.keyboard.press('m');
      if (label === 'back') await page.mouse.click(358, 592);
      await page.evaluate(() => globalThis.__raceAck());
    }
    assert.deepEqual(errors, []);
    meta.browser = browser.version();
  } finally {
    await browser?.close();
    server.close();
  }
} else {
  const env = { ...process.env, TIDE_VIEW_RECORD: frames };
  delete env.TIDE_FRAME_LIMIT;
  execFileSync(desktopBin(), [join(dir, 'hill.js')], { env, stdio: 'inherit', timeout: 460000 });
  for (const tag of labels) {
    const file = join(frames, tag);
    const record = JSON.parse(await readFile(file + '.json', 'utf8'));
    records[tag] = record;
    await writeFile(file + '.png', png(await readFile(file + '.rgba'), ...record.size));
  }
}
const report = Object.fromEntries(Object.entries(records).map(([label, r]) => [label, r.state]));
for (const key of labels) {
  assert.equal(report[key].capture, key);
  assert.equal(report[key].realtime, speed === 'realtime');
  assert.equal(report[key].failure, '');
}
const { driving, paused, resume, muted, finish, restart, returned } = report;
assert.ok(driving.speed > 22 && driving.edges > 0);
assert.equal(driving.stepCount, paused.stepCount);
assert.equal(resume.stepCount, paused.stepCount);
assert.ok(paused.audio.muted && !resume.audio.muted && muted.audio.muted);
assert.ok(!finish.muted && finish.audio.updates > 0 && finish.audio.events.win === 1);
if (mode === 'web') assert.ok(finish.audio.contextTime > 0);
else assert.ok(finish.audio.nonSilentFrames > 0 && !finish.audio.failures);
assert.ok(finish.stepCount > 0 && finish.progress === 1 && finish.finishes === 1);
assert.equal(finish.timer, 'finished');
assert.equal(finish.splits, 4);
assert.deepEqual([report.split1.splits, report.split2.splits, report.split3.splits], [1, 2, 3]);
assert.equal(finish.penalty, 0);
assert.equal(finish.respawns, 0);
assert.equal(finish.lastResult.seconds, finish.time);
assert.equal(finish.lastResult.splits.at(-1), finish.time);
assert.ok(finish.lastResult.splits.every((n, i, list) => n > (list[i - 1] ?? 0)));
assert.ok(
  restart.starts === 2 &&
    restart.time === 0 &&
    restart.splits === 0 &&
    restart.best === finish.time,
);
assert.ok(returned.done && returned.phase === 'menu' && returned.finishes === 1);
if (speed === 'realtime')
  assert.ok(finish.elapsedMs - report.countdown.elapsedMs >= finish.time * 1000 - 100);
await writeFile(join(dir, 'verified.json'), JSON.stringify({ meta, records }, null, 2));
console.log('Passed', mode, finish.time, finish.lastResult.splits, finish.hash);
