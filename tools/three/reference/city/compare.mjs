// Exercise two mutually exclusive views of one *installed* NSH application.
// node tools/three/reference/city/compare.mjs [--ios SIMULATOR_UDID | --device PHONE_UDID] [--count 10000|100000] [--variants | --modes dense,live,serial]
import { discover, select } from '../../../compare/devices.mjs';
import { spawn, execFileSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { PassThrough } from 'node:stream';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';

const device = process.argv.includes('--device');
const ios = process.argv.includes('--ios');
assert(!(ios && device), 'Select either an iOS simulator or a physical phone');
let phone;
if (device) {
  const id = process.argv[process.argv.indexOf('--device') + 1];
  assert(id && !id.startsWith('-'), 'Pass the iPhone UDID from tools/compare/devices.mjs list');
  phone = select(discover('ios', id).targets, id, true);
}
const sim = ios ? process.argv[process.argv.indexOf('--ios') + 1] : null;
if (ios && !sim) throw Error('Pass the booted simulator UDID');
const bid = 'dev.tide3d.pocketcity';
const platform = phone ? 'ios-device' : ios ? 'ios-simulator' : 'macos';
const count = process.argv.includes('--count')
  ? Number(process.argv[process.argv.indexOf('--count') + 1])
  : 100;
assert([100, 10000, 100000].includes(count));
const scale = count > 100;
const kernel = process.argv.includes('--kernel');
const cycles = process.argv.includes('--cycles')
  ? Number(process.argv[process.argv.indexOf('--cycles') + 1])
  : 1;
assert(
  Number.isInteger(cycles) && cycles >= 1 && cycles <= (scale ? 120 : 1),
  'Expected 1–120 cycles for scale trials',
);
const extra = [
  'r30',
  'parallel',
  'oldview',
  'previous',
  'r29',
  'scan',
  'unfused',
  'motion',
  'delta',
  'full',
  'manual',
  'legacy',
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
if (kernel)
  assert(
    scale && !modes.length,
    '--kernel needs 10k or 100k and uses its matched fixed-point pair',
  );
const dir = resolve(
  process.env.CITY_RESULTS ||
    (kernel
      ? 'target/city/kernel/' + count + '/' + cycles
      : cycles > 1
        ? 'target/city/sustained/' + count + '/' + cycles
        : scale
          ? 'target/city/scale/' + count
          : 'target/city/results'),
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
  return {
    ...summary(a),
    p99: quantile(a, 0.99),
    mean: a.reduce((sum, x) => sum + x, 0) / a.length,
  };
};
const shots = scale
  ? Array.from({ length: cycles }, (_, i) =>
      ['all', 'cull', 'window', 'open'].map((s) => (i ? s + '-' + (i + 1) : s)),
    ).flat()
  : ['day', 'detour', 'night', 'ready', 'open'];

async function measure(mode) {
  const env = { ...process.env };
  const native = mode !== 'three';
  const options = {
    TIDE_CITY_TRIAL: native ? 'gpu' : 'three',
    TIDE_CITY_COUNT: String(count),
    TIDE_CITY_KERNEL: kernel ? '1' : null,
    TIDE_CITY_CYCLES: String(cycles),
    TIDE_RETAINED_V30: ['r30', 'oldview', 'r29'].includes(mode) ? '1' : null,
    TIDE_CITY_COPY: mode === 'copy' ? '1' : null,
    TIDE_CITY_SERIAL: mode === 'serial' ? '1' : null,
    TIDE_CITY_WORKER: mode === 'worker' ? '1' : null,
    TIDE_CITY_LIVE: ['baseline', 'live'].includes(mode) ? '1' : null,
    TIDE_CITY_MANUAL: ['previous', 'manual'].includes(mode) ? '1' : null,
    TIDE_RETAINED_SCAN: ['r29', 'scan'].includes(mode) ? '1' : null,
    TIDE_FUSION: ['r29', 'unfused', 'previous'].includes(mode) ? 'off' : null,
    TIDE_INSTANCE_STREAM: ['parallel', 'r30'].includes(mode)
      ? mode
      : ['baseline', 'dense'].includes(mode)
        ? 'dense'
        : ['previous', 'full'].includes(mode)
          ? 'full'
          : mode === 'motion'
            ? 'motion'
            : ['r29', 'delta'].includes(mode)
              ? 'delta'
              : 'auto',
    TIDE_VISIBILITY: ['previous', 'legacy'].includes(mode) ? 'legacy' : 'auto',
    TIDE_WORLD_WORKERS:
      mode === 'baseline' ? '6' : mode.startsWith('fixed') ? mode.slice(5) : 'auto',
    TIDE_RENDER_MODE:
      mode === 'direct' ? 'direct' : ['driven', 'legacy'].includes(mode) ? 'gpu' : 'auto',
  };
  for (const [name, value] of Object.entries(options)) {
    const key = (phone ? 'DEVICECTL_CHILD_' : ios ? 'SIMCTL_CHILD_' : '') + name;
    if (value === null) delete env[key];
    else env[key] = value;
  }
  const child = phone
    ? spawn(
        'xcrun',
        [
          'devicectl',
          'device',
          'process',
          'launch',
          '--device',
          phone.id,
          '--terminate-existing',
          '--console',
          bid,
        ],
        { env },
      )
    : ios
      ? spawn(
          'xcrun',
          ['simctl', 'launch', '--terminate-running-process', '--console-pty', sim, bid],
          { env },
        )
      : spawn(mac, [], { env });
  const states = [];
  const report = { platform, mode, states, cycles };
  if (phone) report.device = { kind: phone.kind, os: phone.os, model: phone.model };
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
    if (child.exitCode === null) child.kill(phone ? 'SIGINT' : 'SIGTERM');
  };
  const timer = setTimeout(stop, scale ? Math.max(120000, cycles * 60000) : 55000);
  try {
    // Apple launchers can forward console output on either stream. Split
    // each independently before merging so fragmented JSON stays intact.
    const lines = new PassThrough({ objectMode: true });
    let sources = 2;
    for (const input of [child.stdout, child.stderr]) {
      createInterface({ input, crlfDelay: Infinity })
        .on('line', (line) => lines.write(line))
        .on('close', () => {
          if (--sources === 0) lines.end();
        });
    }
    for await (const line of lines) {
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
          const { cpuUs, completionUs, streamBytesPerFrame: sizes, ...rest } = event;
          assert.equal(sizes.length, 100);
          assert(sizes.every((n) => Number.isSafeInteger(n) && n >= 0));
          assert.equal(sizes.at(-1), rest.streamBytes);
          assert.equal(cpuUs.length, 100);
          profile = {
            ...rest,
            streamByteStats: {
              ...summary(sizes),
              total: sizes.reduce((a, b) => a + b),
              mean: sizes.reduce((a, b) => a + b) / sizes.length,
              zero: sizes.filter((n) => n === 0).length,
            },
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
      const { capture, intervals, hostMs, hostProcess, workUs, manual, ...state } = event;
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
            retainedChecks,
            retainedTracking,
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
          assert.equal(!!sim.kernel, kernel);
          if (kernel) assert.equal(sim.observedTick, sim.tick);
          assert.equal(sim.count, count);
          assert.equal(sim.cycles, cycles);
          if (ios || phone) {
            assert.equal(hostProcess?.simulator, ios, 'Device mismatch');
            assert.equal(typeof hostProcess.lowPowerMode, 'boolean');
            assert(hostProcess.cpuUs > 0 && hostProcess.rssKiB > 0);
          }
          assert.equal(sim.submitted, capture.split('-')[0] === 'window' ? 100 : count);
          assert.equal(sim.visible, sim.submitted);
          if (native) {
            assert(profile?.draws > 0, 'missing profile for ' + capture);
            assert.equal(summaryBytes, kernel ? (count / 100) * 32 : 72);
            assert.equal(poseBytes, copy ? sim.submitted * 64 : 0);
            assert.equal(regionInstances, copy || kernel ? 0 : sim.submitted);
            if (kernel) {
              assert.equal(profile.kernel.instances, sim.submitted);
              assert.equal(profile.kernel.dispatches, 100);
              assert.equal(profile.kernel.reportBytes, summaryBytes);
              assert.equal(profile.kernel.seedBytes, 0);
              assert.equal(profile.kernel.controlBytes, 0);
              assert.equal(profile.streamByteStats.total, 0);
              assert.equal(transferBytes, 0);
            }
            if (serial) assert.equal(workerCount, 1);
            assert.equal(retainedScene, !copy && !live, 'unexpected static scene reuse');
            if (retainedScene && !manual)
              assert(retainedChecks > 0, 'automatic invalidation guard absent');
            const { planarInstances, denseInstances, streamBytes, planarDispatches } = profile;
            assert.equal(planarInstances + denseInstances, copy || kernel ? 0 : sim.submitted);
            const limit = 16 * planarInstances + 68 * denseInstances;
            assert.equal(manual, Boolean(options.TIDE_CITY_MANUAL));
            if (phone) assert(hostProcess?.rssKiB > 0, 'missing on-device telemetry');
            if (options.TIDE_VISIBILITY === 'legacy') assert.equal(profile.planarClassified, 0);
            if (retainedScene)
              assert.equal(
                retainedTracking,
                manual ? 'manual' : options.TIDE_RETAINED_SCAN ? 'scan' : 'events',
              );
            const b = profile.batches;
            assert.equal(b.full + b.delta + b.motion + b.parallel, planarInstances ? 100 : 0);
            if (options.TIDE_FUSION === 'off') assert.equal(b.fused, 0);
            if (planarInstances && !['auto', 'r30'].includes(options.TIDE_INSTANCE_STREAM)) {
              assert.equal(b[options.TIDE_INSTANCE_STREAM], 100);
            }
            if (planarInstances && options.TIDE_INSTANCE_STREAM !== 'full') {
              assert(streamBytes >= 0 && streamBytes <= limit);
              assert(profile.streamByteStats.max <= limit);
            } else assert.equal(profile.streamByteStats.total, 100 * limit);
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
            // Sample windows include 100 callback intervals. These measure
            // scheduler cadence, never the number of presented frames.
            cadence: {
              samples: intervals.length,
              p99Ms: quantile(intervals, 0.99),
              over25Ms: intervals.filter((ms) => ms > 25).length,
              over50Ms: intervals.filter((ms) => ms > 50).length,
              workP99Ms: native ? profile.encodeMs.p99 : workMs.p99,
            },
            hostMs,
            hostProcess,
            retainedChecks,
            retainedTracking,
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
            profile && !copy ? Math.round(profile.streamByteStats.mean) + ' bound B/update' : '',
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
      if (ios && cycles === 1) {
        await delay(220);
        run('io', sim, 'screenshot', join(dir, mode + '-' + capture + '.png'));
      }
      if (capture === shots.at(-1)) break;
    }
    assert.equal(states.length, shots.length, 'Incomplete NSH replay. See ' + dir);
    if (scale) {
      assert.deepEqual(
        states.map((s) => s.tick),
        shots.map((_, i) => 120 * (i + 1)),
      );
      for (const [i, s] of states.entries()) {
        assert(s.moving > count * (i < 4 ? 0.8 : 0.5) && !s.stranded && !s.violations);
        assert.equal(s.closed, i % 4 === 1 || i % 4 === 2);
        assert.equal(s.night, i % 4 === 3);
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
    writeFileSync(join(dir, mode + '.log'), phone ? raw.replaceAll(phone.id, '<device>') : raw);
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
