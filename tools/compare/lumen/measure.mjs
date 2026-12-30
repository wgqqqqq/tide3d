// Only run one renderer at a time. Keep IPC and readback outside frame timing.
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { execFileSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';
import { child, native, web, warm, stills } from './hosts.mjs';
import { launch } from '../browser.mjs';
import { frameDiff } from '../../three/reference/capture-run.mjs';
const out = resolve(process.argv[2] || 'target/lumen-perf');
const width = 1920,
  height = 1080,
  frames = 480,
  maxInFlight = 2;
const hosts = ['three', 'web', 'native'];
mkdirSync(out, { recursive: true });
function cpu() {
  let total = 0,
    idle = 0;
  for (const core of cpus()) {
    idle += core.times.idle;
    for (const t of Object.values(core.times)) total += t;
  }
  return { idle, total };
}
function busy(a, b = cpu()) {
  return 1 - (b.idle - a.idle) / (b.total - a.total);
}
async function settle() {
  for (let n = 0; n < 3; n++) {
    const a = cpu();
    await sleep(750);
    const load = busy(a);
    if (load < 0.83) return;
    if (n === 0) console.log('Deferring sample, host CPU busy', Math.round(100 * load) + '%');
    await sleep(900);
  }
  console.warn('Shared machine busy, recording concurrent workload');
}
const cmd = (name, ...args) => execFileSync(name, args, { encoding: 'utf8' }).trim();
const meta = {
  width,
  height,
  frames,
  maxInFlight,
  warm,
  stills,
  adapter: cpus()[0].model,
  os: cmd('sw_vers', '-productVersion'),
  revision: cmd('git', '-C', process.env.THREE_DIR || '../three.js', 'rev-parse', 'HEAD'),
  tide: cmd('git', 'rev-parse', 'HEAD'),
};
assert.equal(meta.revision, '9f75186752b0f456519e854f49f326e368bfa956');
const data = { meta, runs: [], quality: [] };
const save = () => writeFileSync(join(out, 'results.json'), JSON.stringify(data, null, 2));
const shot = (chapter, host) => join(out, host + chapter + '.png');
const meter = child(join(out, 'energy'));
async function sample(task) {
  const start = cpu();
  await meter.send('');
  const result = await task();
  const energy = await meter.send('');
  const joules = energy['GPU Energy [nJ]'] * 1e-9;
  assert(Number.isFinite(joules), 'No GPU Energy [nJ] reading on this device');
  if (joules < 0 || (result && joules === 0))
    throw new RangeError('Invalid GPU energy delta: ' + JSON.stringify(energy));
  return { energy, watts: joules / energy.seconds, cpuBusy: busy(start), ...result };
}
async function measure(browser, round, chapter, host) {
  await settle();
  const job = await (host === 'native' ? native : web)({
    browser,
    host,
    chapter,
    width,
    height,
    out,
    shot: shot(chapter, host),
  });
  try {
    const timestamp = new Date().toISOString();
    // Browser rAF or native 60 Hz deadlines. Apply the same queue bound on all hosts.
    // Use a full eight-second cycle in both paths to align the scripted clock.
    const before = await sample(() => sleep(2000));
    const paced = await sample(() => job.run([frames, frames, 60, maxInFlight]));
    const after = await sample(() => sleep(2000));
    const serial = round === 0 ? await job.run([frames, 1, 0]) : null;
    assert.equal(paced.starts.length, frames);
    assert.equal(paced.maxInFlight, maxInFlight);
    assert.equal(paced.peakTracked, maxInFlight);
    if (serial) assert.equal(serial.groups.length, frames);
    const row = { timestamp, round, chapter, host, info: job.info, before, paced, after, serial };
    data.runs.push(row);
    save();
    console.log(
      round,
      chapter,
      host,
      JSON.stringify({
        fps: ((1000 * frames) / paced.ms).toFixed(2),
        serial: serial ? ((1000 * frames) / serial.ms).toFixed(1) : '-',
        watts: [before, paced, after].map((s) => s.watts.toFixed(2)),
        busy: [before, paced, after].map((s) => s.cpuBusy.toFixed(2)),
        span: (paced.energy.seconds - paced.ms / 1000).toFixed(3),
      }),
    );
  } finally {
    await job.close();
  }
}
let browser;
try {
  assert.equal(await meter.receive(), 'ready');
  await settle();
  browser = await launch();
  meta.chrome = browser.version();
  if (process.argv.includes('--resume')) {
    const saved = JSON.parse(readFileSync(join(out, 'results.json')));
    assert.deepEqual(saved.meta, meta);
    data.runs = saved.runs;
  }
  for (const round of [0, 1]) {
    for (const chapter of stills.keys()) {
      const order = hosts.map((_, i) => hosts[(chapter + i) % 3]);
      if (round) order.reverse();
      for (const host of order) {
        if (data.runs.some((r) => r.host === host && r.chapter === chapter && r.round === round))
          continue;
        for (let attempt = 0; ; attempt++) {
          try {
            await measure(browser, round, chapter, host);
            break;
          } catch (e) {
            if (
              !(e instanceof RangeError) ||
              !e.message.startsWith('Invalid GPU energy') ||
              attempt >= 2
            )
              throw e;
            console.warn(e.message, 'Repeating the entire sample');
          }
        }
      }
    }
  }
  const page = await browser.newPage();
  for (const chapter of stills.keys()) {
    for (const host of ['web', 'native']) {
      const diff = await frameDiff(
        page,
        shot(chapter, 'three'),
        shot(chapter, host),
        width,
        height,
      );
      data.quality.push({ chapter, host, ...diff });
    }
  }
  save();
} finally {
  meter.close();
  await browser?.close();
}
