import assert from 'node:assert/strict';
import test from 'node:test';
import { analyze, checkProgress, checkSession, intervals } from './harbor/soak-report.mjs';
import { checkRecording, waitForLaunch } from './harbor/soak-check.mjs';
import { metalReport } from './harbor/display.mjs';

const since = 1798831400000;
const digest = 'local-soak-bundle';
const device = { platform: 'ios', kind: 'simulator' };
function minute(index) {
  const startUs = 800000 + (index - 1) * 60000000;
  const presentCalls = 1 + 1800 * index;
  const intervalsUs = Array(1800).fill(33333);
  intervalsUs[1799] += 600;
  return {
    schema: 1,
    gameSha256: digest,
    launchUnixMs: since + 200,
    width: 2400,
    height: 1080,
    animationRequests: presentCalls,
    idlePresents: 0,
    presentCalls,
    firstPresentMs: 800,
    firstTouchPresentMs: null,
    peakTouches: 0,
    blurCount: 0,
    elapsedMs: 800 + index * 60000,
    process: { pid: 123, rssKiB: 160000 + index, simulator: true },
    timeline: {
      adapter: 'Metal / Apple iOS simulator GPU',
      minutes: index,
      virtualBuild: true,
      debug: false,
      resized: false,
    },
    intervalsUs,
    startUs,
    endUs: startUs + 60000000,
  };
}

function history() {
  const samples = [],
    rounds = [];
  let last = -10000;
  for (let tick = 1; tick <= 73000; tick++) {
    const step = (tick - 1) % 1591;
    const hostMs = (tick * 1000) / 60;
    const wallMs = 250 + hostMs;
    if (step !== 1590 && (tick % 30 || wallMs - last < 10000)) continue;
    const trips = Math.floor((1277 * step) / 1590);
    const moving = 4276 + (1590 - step);
    samples.push({ tick, step, hostMs, wallMs, trips, moving, worldSize: [1600, 720] });
    last = wallMs;
    if (step === 1590)
      rounds.push({
        tick,
        wallMs,
        key: 'veh-0259',
        arrival: 1505,
        stock: 64,
        oil: 1311,
        repelled: 1,
        result: 'won',
        moving,
        trips,
        lamps: ['east-pier-lighthouse'],
        buildings: 284,
        sound: { barrier: 2, repel: 1, bell: 1, ignition: 1 },
      });
  }
  return { schema: 1, started: since + 800, samples, rounds };
}
function capture() {
  return {
    device,
    digest,
    since,
    virtual: true,
    progress: history(),
    minutes: Array.from({ length: 20 }, (_, i) => minute(i + 1)),
  };
}

test('pre-armed collection ignores missing, stale and still-running previous sessions', async () => {
  const first = minute(1);
  const previous = { ...first, launchUnixMs: since + 1 };
  const stale = { ...first, launchUnixMs: since - 1 };
  async function collect(rows) {
    let ready = false;
    let now = since;
    return waitForLaunch(
      () => {
        const row = rows.shift();
        if (!row) throw Error('Not yet readable');
        return row;
      },
      since,
      () => {
        ready = true;
      },
      () => now,
      async (ms) => {
        assert.ok(ready && ms > 0);
        now += rows.length ? ms : 120000;
      },
    );
  }
  assert.equal(await collect([null, null, stale, first]), first);
  assert.equal(await collect([previous, { ...previous, presentCalls: 10 }, first]), first);
  await assert.rejects(collect([null, stale]), /No new readable game session/);
  await assert.rejects(collect([previous, previous]), /No new readable game session/);
});

test('the offline check rebuilds the measurements and rejects relabelled or edited reports', async () => {
  const data = capture();
  const files = { report: analyze(data), external: [], progress: data.progress };
  data.minutes.forEach((m, i) => (files['game-minute-' + (i + 1)] = m));
  const read = async (name) => structuredClone(files[name]);
  const check = (platform, virtual, expected = digest) =>
    checkRecording(platform, virtual, expected, read);
  assert.deepEqual(await check('ios', true), files.report);
  await assert.rejects(check('android', true));
  await assert.rejects(check('ios', false), /Device class/);
  await assert.rejects(check('ios', true, 'wrong bundle'));
  files.report.present.p95 = 1;
  await assert.rejects(check('ios', true), /differs from raw/);

  data.device = { platform: 'android', kind: 'emulator' };
  for (const m of data.minutes) m.timeline.adapter = 'Vulkan / gfxstream';
  files.report = { ...analyze(data), displayError: 'Lost SurfaceFlinger history between polls' };
  files['display-partial'] = {
    launchUnixMs: files.report.startUnixMs,
    source: 'SurfaceFlinger',
    error: files.report.displayError,
  };
  assert.equal((await check('android', true)).displayTiming, null);
  files.report.displayTiming = files.report.present;
  await assert.rejects(check('android', true), /differs from raw/);
  files.report.displayTiming = null;
  files['display-partial'].launchUnixMs++;
  await assert.rejects(check('android', true));
});

test('host interval percentiles retain long frames and distinguish strict thresholds', () => {
  const raw = [100001, 100000, 50001, 50000, 1];
  const data = intervals(raw);
  assert.equal(data.above50, 3 / 5);
  assert.equal(data.above100, 1);
  assert.equal(data.p50, 50.001);
  assert.equal(data.max, 100.001);
  assert.equal(raw[0], 100001);
  for (const u of [[], [1.5], [NaN], [0], [-1], [Infinity]]) assert.throws(() => intervals(u));
});

test('virtual, debug, interrupted, idle, stale and mixed sessions cannot count as physical', () => {
  const validate = (s, d = device, virtual = true) => checkSession(d, s, digest, since, virtual);
  validate(minute(1));
  const ios = { ...device, kind: 'physical' };
  const android = { ...ios, platform: 'android' };
  const s = minute(1);
  assert.throws(() => validate(s, device, false));
  assert.throws(() => validate(s, ios, false));
  s.timeline.virtualBuild = false;
  assert.throws(() => validate(s, ios, false));
  s.process.simulator = false;
  assert.throws(() => validate(s, ios, false));
  s.timeline.adapter = 'Metal / Apple GPU';
  assert.throws(() => validate(s, ios, false), /display instrumentation/);
  s.timeline.displaySource = 'MTLDrawable';
  validate(s, ios, false);
  delete s.timeline.displaySource;
  s.timeline.adapter = 'Vulkan / gfxstream emulator';
  assert.throws(() => validate(s, android, false));
  s.timeline.adapter = 'Vulkan / Mobile GPU';
  validate(s, android, false);
  for (const patch of [
    { gameSha256: 'different' },
    { launchUnixMs: since - 1 },
    { peakTouches: 1, firstTouchPresentMs: 1500 },
    { blurCount: 1 },
    { idlePresents: 1, animationRequests: 1800 },
    { width: 600 },
    { timeline: { ...s.timeline, resized: true } },
    { timeline: { ...s.timeline, debug: true } },
  ])
    assert.throws(() => validate({ ...s, ...patch }, android, false));
});

test('offline iOS checks tie the drawable sequence to the same process as all 20 windows', async () => {
  const data = capture();
  data.device = { platform: 'ios', kind: 'physical' };
  data.virtual = false;
  for (const row of data.minutes) {
    row.process.simulator = false;
    row.timeline.virtualBuild = false;
    row.timeline.adapter = 'Metal / Apple GPU';
    row.timeline.displaySource = 'MTLDrawable';
  }
  const last = data.minutes.at(-1);
  const stampsUs = Array.from(
    { length: 36061 },
    (_, i) => 4500000000 + Math.round((i * 1000000) / 30),
  );
  const display = {
    source: 'MTLDrawable',
    launchUnixMs: last.launchUnixMs,
    gameSha256: digest,
    pid: last.process.pid,
    presentCalls: stampsUs.length,
    acquired: stampsUs.length,
    elapsedMs: last.elapsedMs + 2000,
    peakTouches: 0,
    blurCount: 0,
    idlePresents: 0,
    stampsUs,
  };
  const report = analyze(data);
  report.displayTiming = metalReport(data.device, last, display);
  const files = { report, progress: data.progress, external: [], display };
  data.minutes.forEach((m, i) => (files['game-minute-' + (i + 1)] = m));
  const check = () =>
    checkRecording('ios', false, digest, async (name) => structuredClone(files[name]));
  const good = await check();
  assert.equal(good.displayTiming.callsPerSecond, 30);
  assert.equal(good.displayTiming.count, 36000);
  display.pid++;
  await assert.rejects(check());
  display.pid--;
  report.displayTiming = null;
  await assert.rejects(check(), /differs from raw/);
  report.displayError = 'No snapshot for this launch';
  files['display-partial'] = display;
  await assert.rejects(check(), /incomplete trace/);
  display.stampsUs.fill(0);
  report.displayError = 'No usable Metal presentation timestamps';
  assert.equal((await check()).displayTiming, null);
});

test('twenty windows start at first present and exclude later game steps and rounds', () => {
  const data = capture();
  const report = analyze(data);
  assert.equal(report.class, 'virtual');
  assert.equal(report.present.callsPerSecond, 30);
  assert.equal(report.present.count, 36000);
  assert.equal(report.world.observedRounds, 45);
  assert.equal(report.world.firstObservedMs, 550);
  assert.equal(report.world.wallHz, 60);
  assert.equal(report.displayTiming, null);
  assert.equal(report.energyJoules, null);
  assert.deepEqual(report.sampledRssKiB, { first: 160001, last: 160020, max: 160020 });
  // Move the 45th win just beyond the final present, but before the end
  // of a window incorrectly measured relative to the first game sample.
  const delta = 1200400 - data.progress.rounds[44].wallMs;
  for (const record of [...data.progress.samples, ...data.progress.rounds]) {
    if (record.tick > 500) record.wallMs += delta;
  }
  assert.equal(analyze(data).world.observedRounds, 44);
});

test('a missing, truncated, merged, spliced or re-ordered window never passes', () => {
  for (const change of [
    (a) => a.pop(),
    (a) => a[3].intervalsUs.pop(),
    (a) => a[0].intervalsUs[0]++,
    (a) => a[5].startUs++,
    (a) => a[4].process.pid++,
    (a) => a[2].launchUnixMs++,
    (a) => a[6].width++,
    (a) => a[6].timeline.minutes++,
    (a) => (a[8].timeline.adapter += ' 2'),
    (a) => {
      a[6].presentCalls--;
      a[6].animationRequests--;
    },
    (a) => {
      a[19].intervalsUs[1799]--;
      a[19].endUs--;
      a[19].elapsedMs -= 0.001;
    },
    (a) => {
      a[19].intervalsUs[0] += 60000000;
      a[19].endUs += 60000000;
      a[19].elapsedMs += 60000;
    },
  ]) {
    const data = capture();
    change(data.minutes);
    assert.throws(() => analyze(data), String(change));
  }
});

test('recordings require matching game dimensions, active ticks and a verified receipt every shift', () => {
  for (const change of [
    (p) => (p.started -= 10000),
    (p) => p.samples[3].worldSize[1]--,
    (p) => (p.samples[5].moving = 0),
    (p) => (p.samples[3].hostMs = 0),
    (p) => p.samples[4].step++,
    (p) => p.samples.splice(1, 5),
    (p) => p.rounds.splice(5, 1),
    (p) => (p.rounds[4].repelled = 0),
    (p) => p.rounds[0].arrival++,
    (p) => (p.rounds[3].result = 'lost'),
    (p) => p.rounds[0].stock--,
    (p) => (p.rounds[2].oil = null),
    (p) => (p.rounds[0].lamps = []),
    (p) => p.rounds[0].sound.barrier--,
    (p) => p.rounds[1].trips++,
    (p) => (p.rounds[2].wallMs += 5000),
  ]) {
    const progress = history();
    change(progress);
    assert.throws(() => checkProgress(minute(1), progress), String(change));
  }
  const data = capture();
  data.progress.samples = data.progress.samples.filter((s) => s.tick <= 70000);
  data.progress.rounds = data.progress.rounds.filter((r) => r.tick <= 70000);
  assert.throws(() => analyze(data), /twenty minutes of active gameplay/);
});
