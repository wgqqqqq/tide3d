// Exercise two mutually exclusive views of one *installed* NSH application.
// node tools/three/reference/city/compare.mjs [--ios SIMULATOR_UDID] [--count 10000|100000] [--variants | --modes dense,live,serial]
import { spawn, execFileSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';

const ios = process.argv.includes('--ios');
const sim = ios ? process.argv[process.argv.indexOf('--ios') + 1] : null;
if (ios && !sim) throw Error('Pass the booted simulator UDID');
const bid = 'dev.tide3d.pocketcity';
const platform = ios ? 'ios-simulator' : 'macos';
const count = process.argv.includes('--count')
  ? Number(process.argv[process.argv.indexOf('--count') + 1])
  : 100;
assert([100, 10000, 100000].includes(count));
const scale = count > 100;
const extra = [
  'baseline',
  'dense',
  'live',
  'serial',
  'fixed2',
  'fixed4',
  'fixed6',
  'copy',
  'direct',
  'driven',
  'worker',
];
const modes = process.argv.includes('--modes')
  ? String(process.argv[process.argv.indexOf('--modes') + 1]).split(',')
  : process.argv.includes('--variants')
    ? extra
    : [];
assert(
  !modes.length || (scale && modes.every((m) => extra.includes(m))),
  'Expected a scale and named modes: ' + extra.join(', '),
);
const dir = resolve(
  process.env.CITY_RESULTS || (scale ? 'target/city/scale/' + count : 'target/city/results'),
  platform,
);
mkdirSync(dir, { recursive: true });
const mac = resolve(
  process.env.CITY_MAC || 'target/city/mac/release/nsh-app-tide3d-pocket-city-rust-macos',
);
const run = (...args) => execFileSync('xcrun', ['simctl', ...args], { stdio: 'pipe' });
const quantile = (a, p) => a.toSorted((x, y) => x - y)[Math.ceil(p * a.length) - 1];
const summary = (a) => ({ median: quantile(a, 0.5), p95: quantile(a, 0.95), max: Math.max(...a) });
const work = (a) => {
  assert.equal(a.length, 100);
  assert(a.every((n) => Number.isFinite(n) && n >= 0) && a.some((n) => n > 0));
  return { ...summary(a), mean: a.reduce((sum, x) => sum + x, 0) / a.length };
};
const shots = scale
  ? ['all', 'cull', 'window', 'open']
  : ['day', 'detour', 'night', 'ready', 'open'];

async function measure(mode) {
  const env = { ...process.env };
  const native = mode !== 'three';
  const options = {
    TIDE_CITY_TRIAL: native ? 'gpu' : 'three',
    TIDE_CITY_COUNT: String(count),
    TIDE_CITY_COPY: mode === 'copy' ? '1' : null,
    TIDE_CITY_SERIAL: mode === 'serial' ? '1' : null,
    TIDE_CITY_WORKER: mode === 'worker' ? '1' : null,
    TIDE_CITY_LIVE: ['baseline', 'live'].includes(mode) ? '1' : null,
    TIDE_INSTANCE_STREAM: ['baseline', 'dense'].includes(mode) ? 'dense' : 'auto',
    TIDE_WORLD_WORKERS:
      mode === 'baseline' ? '6' : mode.startsWith('fixed') ? mode.slice(5) : 'auto',
    TIDE_RENDER_MODE: mode === 'direct' ? 'direct' : mode === 'driven' ? 'gpu' : 'auto',
  };
  for (const [name, value] of Object.entries(options)) {
    const key = (ios ? 'SIMCTL_CHILD_' : '') + name;
    if (value === null) delete env[key];
    else env[key] = value;
  }
  const child = ios
    ? spawn(
        'xcrun',
        ['simctl', 'launch', '--terminate-running-process', '--console-pty', sim, bid],
        { env },
      )
    : spawn(mac, [], { env });
  const states = [];
  const report = { platform, mode, states };
  if (scale) report.stages = {};
  let profile,
    raw = '',
    stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    if (ios) {
      try {
        run('terminate', sim, bid);
      } catch {}
    }
    if (child.exitCode === null) child.kill();
  };
  const timer = setTimeout(stop, scale ? 120000 : 55000);
  try {
    const output = ios ? child.stdout : child.stderr;
    (ios ? child.stderr : child.stdout).on('data', (b) => (raw += b));
    for await (const line of createInterface({ input: output, crlfDelay: Infinity })) {
      raw += line + '\n';
      const m = line.match(/(PROFILE|CITY|STARTUP) (\{.*\})$/);
      if (!m) continue;
      const event = JSON.parse(m[2]);
      if (m[1] === 'STARTUP') {
        report.startup = event;
        continue;
      }
      if (m[1] === 'PROFILE') {
        if (scale) {
          const { cpuUs, completionUs, ...rest } = event;
          assert.equal(cpuUs.length, 100);
          profile = {
            ...rest,
            stepMs: summary(cpuUs.map((a) => a[0] / 1000)),
            encodeMs: work(cpuUs.map((a) => a[1] / 1000)),
            completionSamples: completionUs.length,
            completionMs: completionUs.length ? summary(completionUs.map((t) => t / 1000)) : null,
          };
          continue;
        }
        const { cpuMs, ...rest } = event;
        profile = {
          ...rest,
          stepMs: summary(cpuMs.map((a) => a[0])),
          encodeMs: summary(cpuMs.map((a) => a[1])),
        };
        report.profile = profile;
        continue;
      }
      if (event.error) throw Error(event.error);
      report.firstReportMs ??= event.hostMs;
      if (!event.capture) continue;
      const { capture, intervals, hostMs, workUs, ...state } = event;
      assert.equal(capture, shots[states.length]);
      if (scale || capture === 'day') {
        assert(Array.isArray(intervals), 'Missing callback sample');
        assert.equal(intervals.length, 100);
        assert(intervals.every((t) => t > 0 && Number.isFinite(t)));
        const callbackMs = summary(intervals);
        const callbacksPerSecond = (1000 * intervals.length) / intervals.reduce((a, b) => a + b);
        if (scale) {
          const {
            workerCount,
            exportWorkerCount,
            workerLimit,
            live,
            retainedScene,
            jsPhases,
            poseBytes,
            summaryBytes,
            transferBytes,
            regionInstances,
            calls,
            copy,
            serial,
            ...sim
          } = state;
          assert.equal(sim.count, count);
          assert.equal(sim.submitted, capture === 'window' ? 100 : count);
          assert.equal(sim.visible, sim.submitted);
          if (native) {
            assert(profile?.draws > 0, 'missing profile for ' + capture);
            assert.equal(summaryBytes, 72);
            assert.equal(poseBytes, copy ? sim.submitted * 64 : 0);
            assert.equal(regionInstances, copy ? 0 : sim.submitted);
            if (serial) assert.equal(workerCount, 1);
            assert.equal(retainedScene, !copy && !live, 'unexpected static scene reuse');
            const { planarInstances, denseInstances, streamBytes, planarDispatches } = profile;
            assert.equal(planarInstances + denseInstances, copy ? 0 : sim.submitted);
            assert.equal(streamBytes, 16 * planarInstances + 68 * denseInstances);
            assert.equal(planarDispatches, Number(planarInstances > 0));
            assert(
              Math.abs(
                Object.values(profile.meanMs).reduce((a, b) => a + b, 0) - profile.encodeMs.mean,
              ) < 0.002,
            );
            if (options.TIDE_INSTANCE_STREAM === 'dense') assert.equal(planarInstances, 0);
          }
          const workMs = native ? profile.encodeMs : work(workUs.map((t) => t / 1000));
          report.stages[capture] = {
            workMs,
            exportWorkerCount,
            workerLimit,
            retainedScene,
            jsPhases,
            callbackMs,
            callbacksPerSecond,
            workerCount,
            poseBytes,
            summaryBytes,
            transferBytes,
            regionInstances,
            calls,
            profile,
          };
          console.log(
            mode,
            capture,
            callbacksPerSecond.toFixed(1),
            'callbacks/s',
            profile?.path ?? 'WebGL',
            workMs.mean.toFixed(3),
            'ms CPU / callback',
          );
          states.push({ capture, ...sim });
          profile = undefined;
        } else Object.assign(report, { callbackMs, callbacksPerSecond });
      }
      if (!scale) states.push({ capture, ...state });
      console.log(
        platform,
        mode,
        capture,
        event.width,
        event.height,
        event.tick,
        event.delivered,
        event.visible,
      );
      if (ios) {
        await delay(220);
        run('io', sim, 'screenshot', join(dir, mode + '-' + capture + '.png'));
      }
      if (capture === 'open') break;
    }
    assert.equal(states.length, shots.length, 'Incomplete NSH replay. See ' + dir);
    if (scale) {
      assert.deepEqual(
        states.map((s) => s.tick),
        [120, 240, 360, 480],
      );
      for (const [i, s] of states.entries()) {
        assert(s.moving > count * 0.8 && !s.stranded && !s.violations);
        assert.equal(s.closed, i === 1 || i === 2);
        assert.equal(s.night, i === 3);
        assert(s.delivered > (states[i - 1]?.delivered ?? 0));
      }
      assert(states[2].rerouted > 0);
      return report;
    }
    assert.deepEqual(
      states.map((s) => s.tick),
      [120, 360, 660, 960, 1080],
    );
    assert(states.every((s) => !s.violations && !s.stranded));
    assert(states[1].closed && states[1].rerouted > 0 && states[1].visible < 100);
    assert(states[2].night && states[2].delivered > states[1].delivered);
    assert(states[3].repairs >= 120 && states[3].visible === 100);
    assert(states[4].won && !states[4].closed);
    if (mode === 'gpu') assert(profile?.draws > 0);
    console.log(mode, report.callbacksPerSecond, report.callbackMs, report.profile ?? '');
    return report;
  } finally {
    clearTimeout(timer);
    stop();
    writeFileSync(join(dir, mode + '.log'), raw);
  }
}
const gpu = await measure('gpu');
await delay(600);
const three = await measure('three');
assert.deepEqual(gpu.states, three.states);
const results = { gpu, three };
function save() {
  writeFileSync(join(dir, 'compare.json'), JSON.stringify(results, null, 2) + '\n');
}
save();
for (const mode of modes) {
  await delay(500);
  const variant = await measure(mode);
  assert.deepEqual(variant.states, gpu.states);
  results[mode] = variant;
  save();
}
console.log('Matched dimensions and simulation state in', dir);
