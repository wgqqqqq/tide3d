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
  return trackLayer(launchUnixMs, (...args) =>
    execFileSync('adb', ['-s', id, 'shell', 'dumpsys', 'SurfaceFlinger', ...args], {
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'pipe'],
    }),
  );
}

export function trackLayer(launchUnixMs, dump) {
  const trace = { source: 'SurfaceFlinger', launchUnixMs, stampsNs: [], periods: [], polls: 0 };
  let attempts = 0;
  function poll() {
    if (trace.error || complete()) return;
    try {
      trace.layer ??= androidLayer(dump('--list'));
      // adb shell joins its arguments into a remote command. The layer name
      // is allowlisted above, but valid SurfaceView names can contain (BLAST).
      mergeHistory(trace, dump('--latency', "'" + trace.layer + "'"));
    } catch (cause) {
      // The first queue.present can precede both layer registration and
      // the first completed presentation. Retry only before any sample.
      if (!trace.polls && ++attempts < 8) {
        delete trace.layer;
        return;
      }
      // Don't log serials or unrelated layer names on a failed command.
      trace.error =
        cause.code === 'ERR_ASSERTION'
          ? cause.message.split('\n')[0]
          : 'SurfaceFlinger unavailable';
    }
  }
  function complete() {
    const times = trace.stampsNs;
    return (
      times.length > 1 && BigInt(times.at(-1)) - BigInt(times[0]) >= BigInt(lengthUs) * 1000n
    );
  }
  return { trace, poll, complete };
}

export function displayReport(device, launch, raw) {
  assert.equal(raw.launchUnixMs, launch, 'Unrelated display recording');
  assert.equal(device.platform, 'android');
  assert.equal(raw.source, 'SurfaceFlinger');
  assert.ok(!raw.error, raw.error);
  assert.equal(raw.layer, androidLayer(raw.layer));
  assert.ok(
    Number.isSafeInteger(raw.polls) && raw.polls > 1 && raw.periods.length > 0,
    'Missing SurfaceFlinger samples',
  );
  assert.equal(raw.periods[0].firstFrame, 0);
  for (const [i, { firstFrame, periodNs }] of raw.periods.entries()) {
    assert.ok(
      Number.isSafeInteger(firstFrame) && firstFrame >= 0 && firstFrame <= raw.stampsNs.length,
    );
    assert.ok(Number.isSafeInteger(periodNs) && periodNs > 0);
    if (i) assert.ok(firstFrame >= raw.periods[i - 1].firstFrame);
  }
  for (const n of raw.stampsNs) {
    assert.ok(
      typeof n === 'string' && /^[1-9]\d*$/.test(n) && BigInt(n) < BigInt(pending),
      'Invalid SurfaceFlinger timestamp',
    );
  }
  // Subtract before converting to a Number, even after months of uptime.
  const times = raw.stampsNs.map((n) =>
    Number((BigInt(n) - BigInt(raw.stampsNs[0]) + 500n) / 1000n),
  );
  return summarizeDisplay(raw.source, times);
}

export function presentation(device, finalMinute, trace) {
  return device.platform === 'ios'
    ? metalReport(device, finalMinute, trace)
    : displayReport(device, finalMinute.launchUnixMs, trace);
}

export function displayFailure(error) {
  return error.code === 'ERR_ASSERTION'
    ? error.message.split('\n')[0]
    : 'Display timestamps unavailable';
}

// Metal's presentedTime is in host seconds, recorded to the nearest us.
// Preserve the acquisition sequence and all actual gaps. Only callbacks for
// the end of the two-second tail may still be pending at the snapshot.
export function metalReport(device, minute, raw) {
  assert.equal(device.platform, 'ios');
  assert.equal(device.kind, 'physical');
  assert.equal(minute.timeline.minutes, 20);
  assert.equal(minute.timeline.displaySource, 'MTLDrawable');
  assert.equal(raw.source, 'MTLDrawable');
  assert.equal(raw.launchUnixMs, minute.launchUnixMs, 'Unrelated display recording');
  assert.ok(!raw.error, raw.error);
  assert.equal(raw.gameSha256, minute.gameSha256);
  assert.equal(raw.pid, minute.process.pid);
  assert.equal(raw.blurCount, 0);
  assert.equal(raw.peakTouches, 0);
  assert.equal(raw.idlePresents, 0);
  assert.ok(
    raw.elapsedMs >= minute.elapsedMs + 2000 && raw.elapsedMs <= minute.elapsedMs + 15000,
  );
  assert.equal(raw.presentCalls, raw.acquired, 'Missing drawables');
  assert.ok(raw.presentCalls > minute.presentCalls);
  assert.equal(raw.stampsUs.length, raw.acquired);
  const times = [];
  let pending = 0,
    skipped = 0,
    repeated = 0;
  for (const [i, time] of raw.stampsUs.entries()) {
    assert.ok(Number.isSafeInteger(time) && time >= -1, 'Invalid Metal timestamp');
    if (time === -1) {
      assert.ok(i >= minute.presentCalls, 'Missing Metal callback');
      pending++;
      continue;
    }
    assert.equal(pending, 0, 'Unresolved callback inside Metal recording');
    if (time === 0) skipped++;
    else if (time === times.at(-1)) repeated++;
    else {
      assert.ok(!times.length || time > times.at(-1), 'Unordered Metal timestamps');
      times.push(time);
    }
  }
  assert.ok(times.length > 1, 'No usable Metal presentation timestamps');
  assert.ok(
    times.at(-1) - times[0] <= (raw.elapsedMs - minute.firstPresentMs + 100) * 1000,
    'Metal recording longer than process lifetime',
  );
  return {
    ...summarizeDisplay(raw.source, times),
    snapshot: { acquired: raw.acquired, pending, skipped, repeated },
  };
}

function summarizeDisplay(source, times) {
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
    source,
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
