import assert from 'node:assert/strict';
import { validateSession } from '../../native/game-device.mjs';

export function intervals(us) {
  const sorted = us.toSorted((a, b) => a - b);
  const count = sorted.length;
  assert.ok(
    count && sorted.every((i) => Number.isSafeInteger(i) && i > 0),
    'Invalid present interval',
  );
  const durationMs = sorted.reduce((a, b) => a + b, 0) / 1000;
  const percentile = (q) => sorted[Math.ceil(count * q) - 1] / 1000;
  return {
    count,
    durationMs,
    callsPerSecond: (count * 1000) / durationMs,
    p50: percentile(0.5),
    p95: percentile(0.95),
    p99: percentile(0.99),
    max: percentile(1),
    above50: sorted.filter((i) => i > 50000).length / count,
    above100: sorted.filter((i) => i > 100000).length,
  };
}

export function checkSession(device, session, digest, since, virtual) {
  const { platform, kind } = device;
  assert.ok(['ios', 'android'].includes(platform));
  assert.equal(
    kind,
    virtual ? (platform === 'ios' ? 'simulator' : 'emulator') : 'physical',
    'Device class',
  );
  validateSession(session, digest, since);
  const { timeline: t } = session;
  assert.equal(t.virtualBuild, virtual, 'Wrong build');
  assert.equal(t.debug, false);
  assert.equal(t.resized, false, 'Surface changed');
  if (platform === 'ios') assert.equal(session.process.simulator, virtual);
  assert.equal(
    t.displaySource,
    platform === 'ios' && !virtual ? 'MTLDrawable' : undefined,
    'Wrong display instrumentation',
  );
  assert.match(t.adapter, platform === 'ios' ? /^Metal \/ .+/ : /^Vulkan \/ .+/);
  if (!virtual) assert.doesNotMatch(t.adapter, /simulator|emulator|gfxstream|swiftshader/i);
  assert.equal(session.blurCount, 0, 'Interrupted session');
  assert.equal(session.peakTouches, 0, 'Unexpected live input during scripted run');
  assert.equal(session.idlePresents, 0, 'Idle frame inside the capture');
  assert.ok(session.width > session.height && session.height >= 720);
  assert.ok(Number.isInteger(session.process.pid) && session.process.pid > 0);
  assert.ok(Number.isInteger(t.minutes) && t.minutes >= 0 && t.minutes <= 20);
}

export function checkProgress(session, progress) {
  assert.equal(progress.schema, 1);
  assert.ok(
    Number.isSafeInteger(progress.started) &&
      progress.started >= session.launchUnixMs &&
      progress.started <= session.launchUnixMs + session.firstPresentMs + 1000,
    'Unrelated recording',
  );
  const { samples, rounds } = progress;
  const expectedWidth = Math.round((720 * session.width) / session.height);
  const first = samples[0],
    last = samples.at(-1);
  assert.ok(first && first.tick === 30 && last.tick > first.tick);
  const gaps = [];
  for (const [i, s] of samples.entries()) {
    assert.deepEqual(s.worldSize, [expectedWidth, 720]);
    assert.ok(
      Number.isSafeInteger(s.tick) && s.step === (s.tick - 1) % 1591,
      'World did not advance',
    );
    assert.ok(
      Number.isFinite(s.wallMs) && Number.isFinite(s.hostMs) && s.wallMs >= 0 && s.hostMs >= 0,
    );
    assert.ok(Number.isSafeInteger(s.moving) && s.moving > 0 && s.moving <= 9520);
    assert.ok(Number.isSafeInteger(s.trips) && s.trips >= 0);
    // An afterStep observer can run inside a six-step catch-up batch. The
    // host clock already includes the entire batch, unlike the world tick.
    const hostTicks = (s.hostMs - first.hostMs) * 0.06;
    assert.ok(Math.abs(hostTicks - (s.tick - first.tick)) <= 6, 'Fixed-step clock mismatch');
    assert.ok(s.tick % 30 === 0 || s.step === 1590, 'Unexpected recording step');
    if (i) {
      const prev = samples[i - 1];
      assert.ok(s.tick > prev.tick && s.wallMs > prev.wallMs && s.hostMs >= prev.hostMs);
      const gap = s.wallMs - prev.wallMs;
      assert.ok(gap <= 30000, 'Missing gameplay heartbeat');
      gaps.push(gap);
    }
  }
  assert.equal(rounds.length, Math.floor(last.tick / 1591), 'Missing round');
  for (const [i, r] of rounds.entries()) {
    assert.equal(r.tick, (i + 1) * 1591);
    const sample = samples.find((s) => s.tick === r.tick);
    assert.ok(sample && Number.isFinite(r.wallMs) && Math.abs(r.wallMs - sample.wallMs) < 100);
    assert.equal(sample.moving, r.moving);
    assert.equal(sample.trips, r.trips);
    assert.equal(r.result, 'won');
    assert.equal(r.key, 'veh-0259');
    assert.equal(r.arrival, 1505);
    assert.equal(r.stock, 64);
    assert.equal(r.oil, 1311);
    assert.equal(r.repelled, 1);
    assert.equal(r.moving, 4276);
    assert.equal(r.trips, 1277);
    assert.deepEqual(r.lamps, ['east-pier-lighthouse']);
    assert.equal(r.buildings, 284);
    assert.deepEqual(r.sound, { barrier: 2, repel: 1, bell: 1, ignition: 1 });
  }
  return { first, last, maxGapMs: Math.max(...gaps) };
}

export function analyze({ device, minutes, progress, digest, since, virtual, external = [] }) {
  assert.equal(minutes.length, 20, 'Expected twenty complete minutes');
  const start = minutes[0];
  let prior = Math.round(start.firstPresentMs * 1000),
    frames = 1;
  const all = [];
  const data = minutes.map((s, i) => {
    checkSession(device, s, digest, since, virtual);
    for (const key of ['launchUnixMs', 'width', 'height', 'firstPresentMs'])
      assert.equal(s[key], start[key], key);
    assert.equal(s.process.pid, start.process.pid, 'Different process');
    assert.equal(s.timeline.adapter, start.timeline.adapter);
    assert.equal(s.timeline.displaySource, start.timeline.displaySource);
    assert.equal(s.timeline.minutes, i + 1);
    assert.equal(s.startUs, prior, 'Gap between windows');
    assert.equal(s.endUs, Math.round(s.elapsedMs * 1000));
    const timing = intervals(s.intervalsUs);
    assert.equal(timing.durationMs, (s.endUs - s.startUs) / 1000, 'Missing intervals');
    assert.ok(
      timing.durationMs >= 60000 && s.endUs - s.startUs - s.intervalsUs.at(-1) < 60000000,
      'Partial or merged window',
    );
    frames += timing.count;
    assert.equal(s.presentCalls, frames, 'Skipped presents');
    prior = s.endUs;
    all.push(...s.intervalsUs);
    return { minute: i + 1, ...timing, process: s.process };
  });
  const { first, last, maxGapMs } = checkProgress(start, progress);
  const activeMs = last.wallMs - first.wallMs;
  const activeTicks = last.tick - first.tick;
  const hostMs = last.hostMs - first.hostMs;
  assert.ok(activeMs >= 1200000 && activeMs < 1260000, 'Need twenty minutes of active gameplay');
  assert.ok(progress.rounds.length > 0);
  const trace = intervals(all);
  // Date.now() anchors the monotonic game trace to the host launch (ms
  // precision). The first game sample is tick 30, not the first present.
  const epochOffsetMs = progress.started - start.launchUnixMs;
  const beginMs = start.startUs / 1000 - epochOffsetMs;
  const endMs = prior / 1000 - epochOffsetMs;
  assert.ok(
    first.wallMs <= beginMs + 30000 && last.wallMs >= endMs - 30000,
    'Progress does not cover the recorded window',
  );
  const within = (s) => s.wallMs >= beginMs && s.wallMs <= endMs;
  const played = progress.samples.filter(within);
  const finished = progress.rounds.filter(within);
  assert.ok(finished.length && played.length, 'No gameplay in the present window');
  const lastObserved = played.at(-1);
  const worst = data.reduce((a, b) => (a.callsPerSecond < b.callsPerSecond ? a : b));
  const slowest = data.reduce((a, b) => (a.p95 > b.p95 ? a : b));
  const memory = data.map((d) => d.process.rssKiB);
  return {
    device,
    class: virtual ? 'virtual' : 'physical',
    digest,
    startUnixMs: start.launchUnixMs,
    adapter: start.timeline.adapter,
    surface: [start.width, start.height],
    internal: first.worldSize,
    boundary:
      'Host intervals end after queue.present and include pacing and backpressure. Compositor timestamps, when available, are reported separately in displayTiming.',
    present: trace,
    worstMinute: worst.minute,
    highestP95Minute: slowest.minute,
    sampledRssKiB: { first: memory[0], last: memory.at(-1), max: Math.max(...memory) },
    world: {
      observedRounds: finished.length,
      lastObservedTick: lastObserved.tick,
      firstObservedMs: played[0].wallMs - beginMs,
      lastObservedMs: lastObserved.wallMs - beginMs,
      progressWindowMs: activeMs,
      progressTicks: activeTicks,
      wallHz: (activeTicks * 1000) / activeMs,
      hostMs,
      wallTickDeficit: activeMs * 0.06 - activeTicks,
      hostTickDifference: hostMs * 0.06 - activeTicks,
      maxGapMs,
    },
    mediumPresentProxy: {
      meanAtLeast29_5: trace.callsPerSecond >= 29.5,
      p95AtMost35: trace.p95 <= 35,
      above50AtMostOnePercent: trace.above50 <= 0.01,
      noGapAbove100: trace.above100 === 0,
    },
    displayTiming: null,
    energyJoules: null,
    external,
    minutes: data,
  };
}
