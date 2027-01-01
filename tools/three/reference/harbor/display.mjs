// Independent compositor timestamps. Never infer displayed frames from
// queue.present, CADisplayLink, the configured refresh rate, or CPU time.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { intervals } from './soak-report.mjs';

const lengthUs = 1200_000_000;
const pending = '9223372036854775807';
const packageName = 'dev.tide3d.soak/android.app.NativeActivity';

export function androidLayer(list) {
  // Android 17 adds RequestedLayerState metadata to --list. Only accept
  // names belonging to the dedicated NativeActivity and safe for adb shell.
  const layers = list
    .split(/\r?\n/)
    .map(
      (line) =>
        line
          .trim()
          .replace(/^RequestedLayerState\{/, '')
          .split(/[ }\t]/)[0],
    )
    .filter((name) =>
      /^(VRI-|SurfaceView\[)?dev\.tide3d\.soak\/android\.app\.NativeActivity\]?(\(BLAST\))?#\d+$/.test(
        name,
      ),
    );
  assert.equal(
    layers.length,
    1,
    'Cannot identify a unique SurfaceFlinger layer for ' + packageName,
  );
  return layers[0];
}

export function latency(text) {
  const [period, ...rows] = text.trim().split(/\r?\n/);
  assert.ok(/^\d+$/.test(period) && Number(period) > 0, 'Missing SurfaceFlinger refresh period');
  const shown = [];
  let prev = 0n;
  for (const row of rows) {
    const fields = row.trim().split(/\s+/);
    assert.ok(
      fields.length === 3 && fields.every((x) => /^\d+$/.test(x)),
      'Invalid SurfaceFlinger frame',
    );
    // FrameTracker dumps desiredPresentTime, actualPresentTime and frameReadyTime.
    const actual = fields[1];
    if (actual === '0' || actual === pending) continue;
    const stamp = BigInt(actual);
    assert.ok(stamp >= prev, 'Unordered presentation times');
    if (stamp !== prev) shown.push(actual);
    prev = stamp;
  }
  assert.ok(shown.length, 'No completed frames in the SurfaceFlinger history');
  return { periodNs: Number(period), shown };
}

// Successive dumps must overlap. A rolling buffer which has wrapped between
// polls is not evidence for the frames that disappeared.
export function mergeHistory(trace, dump) {
  const { shown, periodNs } = latency(dump);
  const previous = trace.stampsNs.at(-1);
  let start = 0;
  if (previous !== undefined) {
    const index = shown.indexOf(previous);
    assert.ok(index >= 0, 'Lost SurfaceFlinger history between polls');
    start = index + 1;
    const n = Math.min(start, trace.stampsNs.length);
    assert.deepEqual(
      shown.slice(start - n, start),
      trace.stampsNs.slice(-n),
      'Changed frame history',
    );
  }
  trace.stampsNs.push(...shown.slice(start));
  if (trace.periods.at(-1)?.periodNs !== periodNs)
    trace.periods.push({ firstFrame: trace.stampsNs.length - (shown.length - start), periodNs });
  trace.polls++;
}

export function androidScreen(id, launchUnixMs) {
  const trace = { source: 'SurfaceFlinger', launchUnixMs, stampsNs: [], periods: [], polls: 0 };
  const dump = (...args) =>
    execFileSync('adb', ['-s', id, 'shell', 'dumpsys', 'SurfaceFlinger', ...args], {
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  function poll() {
    if (trace.error || complete()) return;
    try {
      trace.layer ??= androidLayer(dump('--list'));
      // adb shell joins its arguments into a remote command. The layer name
      // is allowlisted above, but valid SurfaceView names can contain (BLAST).
      mergeHistory(trace, dump('--latency', "'" + trace.layer + "'"));
    } catch (cause) {
      // Don't log serials or unrelated layer names on a failed command.
      trace.error =
        cause.code === 'ERR_ASSERTION'
          ? cause.message.split('\n')[0]
          : 'SurfaceFlinger unavailable';
    }
  }
  function complete() {
    const times = trace.stampsNs;
    return times.length > 1 && BigInt(times.at(-1)) - BigInt(times[0]) >= BigInt(lengthUs) * 1000n;
  }
  return { trace, poll, complete };
}

export function displayReport(device, launch, raw) {
  assert.equal(raw.launchUnixMs, launch, 'Unrelated display recording');
  assert.equal(device.platform, 'android');
  assert.equal(raw.source, 'SurfaceFlinger');
  assert.ok(!raw.error, raw.error);
  assert.equal(raw.layer, androidLayer(raw.layer));
  assert.ok(raw.polls > 1 && raw.periods.length > 0, 'Missing SurfaceFlinger samples');
  // Subtract before converting to a Number, even after months of uptime.
  const times = raw.stampsNs.map((n) =>
    Number((BigInt(n) - BigInt(raw.stampsNs[0]) + 500n) / 1000n),
  );
  assert.ok(times.length > 1 && times.at(-1) - times[0] >= lengthUs, 'Short display recording');
  let last = times[0],
    next = last + 60_000_000;
  const us = [],
    minutes = [];
  let first = 0;
  for (let i = 1; i < times.length; i++) {
    const delta = times[i] - last;
    assert.ok(Number.isSafeInteger(delta) && delta > 0, 'Invalid display timestamp');
    us.push(delta);
    last = times[i];
    if (last >= next) {
      assert.ok(last < next + 60_000_000, 'Missing display minute');
      minutes.push({ minute: minutes.length + 1, ...intervals(us.slice(first)) });
      first = us.length;
      next += 60_000_000;
      if (minutes.length === 20) break;
    }
  }
  assert.equal(minutes.length, 20);
  const total = intervals(us);
  return {
    source: raw.source,
    ...total,
    worstMinute: minutes.reduce((a, b) => (a.callsPerSecond < b.callsPerSecond ? a : b)).minute,
    highestP95Minute: minutes.reduce((a, b) => (a.p95 > b.p95 ? a : b)).minute,
    medium: {
      meanAtLeast29_5: total.callsPerSecond >= 29.5,
      p95AtMost35: total.p95 <= 35,
      above50AtMostOnePercent: total.above50 <= 0.01,
      noGapAbove100: total.above100 === 0,
    },
    minutes,
  };
}
