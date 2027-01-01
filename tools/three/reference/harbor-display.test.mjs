import test from 'node:test';
import assert from 'node:assert/strict';
import { androidLayer, displayReport, latency, mergeHistory } from './harbor/display.mjs';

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
  assert.throws(() => displayReport(device, launch, { ...trace, stampsNs: stampsNs.slice(0, -1) }));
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
