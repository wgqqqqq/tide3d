// Exercise two mutually exclusive views of one *installed* NSH application.
// node tools/three/reference/city/compare.mjs [--ios SIMULATOR_UDID]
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
const dir = resolve(process.env.CITY_RESULTS || 'target/city/results', platform);
mkdirSync(dir, { recursive: true });
const mac = resolve(
  process.env.CITY_MAC || 'target/city/mac/release/nsh-app-tide3d-pocket-city-rust-macos',
);
const run = (...args) => execFileSync('xcrun', ['simctl', ...args], { stdio: 'pipe' });
const quantile = (a, p) => a.toSorted((x, y) => x - y)[Math.ceil(p * a.length) - 1];
const summary = (a) => ({ median: quantile(a, 0.5), p95: quantile(a, 0.95), max: Math.max(...a) });
const shots = ['day', 'detour', 'night', 'ready', 'open'];

async function measure(mode) {
  const env = { ...process.env, [ios ? 'SIMCTL_CHILD_TIDE_CITY_TRIAL' : 'TIDE_CITY_TRIAL']: mode };
  const child = ios
    ? spawn(
        'xcrun',
        ['simctl', 'launch', '--terminate-running-process', '--console-pty', sim, bid],
        { env },
      )
    : spawn(mac, [], { env });
  const states = [];
  const report = { platform, mode, states };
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
  const timer = setTimeout(stop, 55000);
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
      const { capture, intervals, hostMs, ...state } = event;
      assert.equal(capture, shots[states.length]);
      if (capture === 'day') {
        assert(Array.isArray(intervals), 'Missing callback sample');
        assert.equal(intervals.length, 100);
        assert(intervals.every((t) => t > 0 && Number.isFinite(t)));
        report.callbackMs = summary(intervals);
        report.callbacksPerSecond = (1000 * intervals.length) / intervals.reduce((a, b) => a + b);
      }
      states.push({ capture, ...state });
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
writeFileSync(join(dir, 'compare.json'), JSON.stringify({ gpu, three }, null, 2) + '\n');
console.log('Matched dimensions and simulation state in', dir);
