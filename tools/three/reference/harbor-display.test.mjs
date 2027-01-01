import test from 'node:test';
import assert from 'node:assert/strict';
import {
  androidLayer,
  displayReport,
  latency,
  mergeHistory,
  metalReport,
  trackLayer,
} from './harbor/display.mjs';

const layer = 'VRI-dev.tide3d.soak/android.app.NativeActivity#424';
const device = { kind: 'emulator', platform: 'android' };
const launch = 1798832673964;
const metal = { kind: 'physical', platform: 'ios' };
const dump = (...times) => ['16666666', ...times.map((s) => '50\t' + s + '\t49')].join('\n');

test('only one unambiguous game layer may supply display evidence', () => {
  const list =
    'RequestedLayerState{' +
    layer +
    ' parentId=423}\nActivityRecord{dev.tide3d.soak/android.app.NativeActivity}';
  assert.equal(androidLayer(list), layer);
  const view = 'SurfaceView[dev.tide3d.soak/android.app.NativeActivity](BLAST)#88';
  assert.equal(androidLayer(view), view);
  assert.throws(() => androidLayer(view + "'"));
  for (const x of [
    'other',
    layer.replace('.soak', '.game'),
    layer + ';echo',
    layer + '\n' + layer + '1',
  ])
    assert.throws(() => androidLayer(x));
});

test('SurfaceFlinger uses actual presentation, discards pending entries and requires overlap', () => {
  const pending = '9223372036854775807';
  assert.deepEqual(latency(dump(0, 11, 11, 12, pending)), {
    periodNs: 16666666,
    shown: ['11', '12'],
  });
  const trace = { stampsNs: [], polls: 0, periods: [] };
  mergeHistory(trace, dump(11, 12, 13, pending));
  mergeHistory(trace, dump(12, 13, 14, 15));
  assert.deepEqual(trace.stampsNs, ['11', '12', '13', '14', '15']);
  assert.throws(() => mergeHistory(trace, dump(17, 18)), /Lost SurfaceFlinger/);
  assert.throws(() => mergeHistory(trace, dump(13, 15, 17)), /Changed frame/);
  assert.throws(() => latency(dump(7, 6)), /Unordered/);
  assert.throws(() => latency(dump(0, pending)));
  assert.throws(() => latency('15\ninvalid'));
});

test('early layer registration can lag the first submission, lost history cannot be retried', () => {
  let registered = false;
  let frames = dump(0);
  const screen = trackLayer(launch, (arg) =>
    arg === '--list' ? (registered ? layer : '') : frames,
  );
  screen.poll();
  registered = true;
  screen.poll();
  assert.equal(screen.trace.polls, 0);
  assert.equal(screen.trace.error, undefined);
  frames = dump(1, 2);
  screen.poll();
  frames = dump(2, 3);
  screen.poll();
  assert.deepEqual(screen.trace.stampsNs, ['1', '2', '3']);
  frames = dump(4, 5);
  screen.poll();
  assert.match(screen.trace.error, /Lost SurfaceFlinger history/);
  frames = dump(3, 4, 5);
  screen.poll();
  assert.equal(screen.trace.polls, 2);
  assert.equal(screen.complete(), false);
  const missing = trackLayer(launch, () => 'unrelated activity');
  for (let i = 0; i < 10; i++) missing.poll();
  assert.match(missing.trace.error, /unique SurfaceFlinger layer/);
  assert.equal(missing.trace.polls, 0);
});

test('separate twenty-minute presentation windows preserve time gaps and long uptimes', () => {
  const start = 17988326739649999n;
  const stampsNs = Array.from({ length: 30001 }, (_, i) => String(start + BigInt(i) * 40000000n));
  const trace = {
    source: 'SurfaceFlinger',
    layer,
    launchUnixMs: launch,
    periods: [{ firstFrame: 0, periodNs: 16666666 }],
    polls: 1501,
    stampsNs,
  };
  const report = displayReport(device, launch, trace);
  assert.equal(report.count, 30000);
  assert.equal(report.callsPerSecond, 25);
  assert.equal(report.minutes.length, 20);
  assert.equal(report.p95, 40);
  assert.equal(report.medium.p95AtMost35, false);
  assert.throws(() => displayReport(metal, launch, trace));
  assert.throws(() => displayReport(device, launch + 1, trace));
  assert.throws(() => displayReport(device, launch, { ...trace, error: 'Lost polling overlap' }));
  assert.throws(() =>
    displayReport(device, launch, { ...trace, stampsNs: stampsNs.slice(0, -1) }),
  );
});

test('a compositor timestamp gap is included even when no new frame is submitted', () => {
  const stampsNs = Array.from({ length: 30001 }, (_, i) =>
    String(40000000n + BigInt(i) * 40000000n),
  );
  stampsNs.splice(301, 2);
  const trace = {
    source: 'SurfaceFlinger',
    layer,
    launchUnixMs: launch,
    periods: [{ firstFrame: 0, periodNs: 16666666 }],
    polls: 1501,
    stampsNs,
  };
  const report = displayReport(device, launch, trace);
  assert.equal(report.max, 120);
  assert.equal(report.above100, 1);
  assert.equal(report.worstMinute, 1);
  assert.equal(report.medium.noGapAbove100, false);
  stampsNs[301] = stampsNs[300];
  assert.throws(() => displayReport(device, launch, trace));
});

function drawables() {
  const minute = {
    launchUnixMs: launch,
    timeline: { displaySource: 'MTLDrawable', minutes: 20 },
    process: { pid: 456 },
    presentCalls: 30001,
    gameSha256: 'same-bundle',
    firstPresentMs: 700,
    elapsedMs: 1200700,
  };
  const stampsUs = Array.from({ length: 30051 }, (_, i) => 2_000_000_000 + i * 40000);
  const raw = {
    launchUnixMs: launch,
    gameSha256: minute.gameSha256,
    pid: minute.process.pid,
    source: 'MTLDrawable',
    elapsedMs: 1202701,
    stampsUs,
    acquired: stampsUs.length,
    presentCalls: stampsUs.length,
    blurCount: 0,
    peakTouches: 0,
    idlePresents: 0,
  };
  return { minute, raw };
}

test('Metal counts distinct positive presentation times and preserves skipped-frame gaps', () => {
  const { minute, raw } = drawables();
  const { stampsUs } = raw;
  stampsUs[23] = 0;
  stampsUs[24] = stampsUs[22];
  stampsUs[stampsUs.length - 1] = -1;
  const r = metalReport(metal, minute, raw);
  assert.equal(r.source, 'MTLDrawable');
  assert.equal(r.count, 29998);
  assert.deepEqual(r.snapshot, { acquired: 30051, pending: 1, skipped: 1, repeated: 1 });
  assert.equal(r.max, 120);
  assert.equal(r.minutes.length, 20);
  assert.equal(r.minutes[0].above100, 1);
  assert.equal(r.medium.noGapAbove100, false);
});

test('Metal never infers presentation from submissions, pending callbacks or another run', () => {
  const { minute, raw } = drawables();
  assert.throws(() => metalReport(device, minute, raw));
  for (const change of [
    (t) => t.launchUnixMs++,
    (t) => t.pid++,
    (t) => (t.gameSha256 += '2'),
    (t) => (t.source = 'SurfaceFlinger'),
    (t) => t.acquired--,
    (t) => t.stampsUs.pop(),
    (t) => t.blurCount++,
    (t) => t.peakTouches++,
    (t) => t.idlePresents++,
    (t) => (t.elapsedMs -= 1000),
    (t) => t.stampsUs.fill(0),
    (t) => t.stampsUs.fill(-1),
    (t) => (t.stampsUs[7] = -1),
    (t) => (t.stampsUs[42] = -2),
    (t) => (t.stampsUs[10] = 0.3),
    (t) => (t.stampsUs[17] = t.stampsUs[12]),
    (t) => t.stampsUs.fill(0, 29000),
    (t) => (t.stampsUs[30002] = -1),
    (t) => (t.stampsUs[t.acquired - 1] += 10_000_000),
  ]) {
    const other = structuredClone(raw);
    change(other);
    assert.throws(() => metalReport(metal, minute, other), String(change));
  }
});
