// Offline checks for the two independent, matched-precision experiments.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { mobileReport } from './mobile-report.mjs';

const root = process.argv[2];
function read(file, raw) {
  return JSON.parse(
    readFileSync(
      root
        ? join(root, raw)
        : new URL('../../../../docs/kernel/' + file + '.json', import.meta.url),
    ),
  );
}
const rows = [];
for (const kind of ['kernel', 'float'])
  for (const count of [10000, 100000]) {
    const pair = (os) =>
      read(kind + '-' + os + '-' + count, join(kind, String(count), os, 'compare.json'));
    const mobile = pair('ios-simulator');
    const kernel = kind === 'kernel';
    assert.throws(() => mobileReport(mobile, true), /Physical iPhone/);
    assert.equal(mobileReport(mobile).cycles, 1);
    const frames = read(
      kind + '-pixels-' + count,
      join(kind, String(count), 'ios-simulator', 'pixels.json'),
    );
    assert.deepEqual(
      frames.map((f) => f.capture),
      ['all', 'cull', 'window', 'open'],
    );
    for (const os of ['macos', 'ios-simulator']) {
      const { gpu, three } = pair(os);
      assert.deepEqual(gpu.states, three.states);
      assert.equal(gpu.states.length, 4);
      for (const [j, s] of gpu.states.entries()) {
        const key = s.capture;
        assert.equal(key, frames[j].capture);
        assert.equal(s.tick, 120 * (j + 1));
        assert.equal(s.count, count);
        assert.equal(s.submitted, j === 2 ? 100 : count);
        assert.equal(s.visible, s.submitted);
        assert(!s.stranded && !s.violations && s.moving > count * 0.8);
        assert.equal(s.kernel, kernel);
        assert(s.delivered > (gpu.states[j - 1]?.delivered ?? 0));
        if (j > 0) assert(s.rerouted > 0);
        if (os === 'ios-simulator') {
          assert.equal(frames[j].width, s.width);
          assert.equal(frames[j].height, s.height);
          assert(frames[j].rgbMAE >= 0 && frames[j].rgbMAE < 4 && frames[j].fractionOver16 < 0.13);
        }
        for (const k of [
          'waiting',
          'moving',
          'delivered',
          'occupants',
          'rerouted',
          'closed',
          'night',
        ])
          assert.equal(s[k], mobile.gpu.states[j][k]);
        for (const run of [gpu, three]) {
          const q = run.stages[key];
          assert.equal(run.platform, os);
          assert.equal(q.cadence.samples, 100);
          assert(q.workMs.mean > 0 && q.workMs.p99 >= q.workMs.p95);
        }
        const stage = gpu.stages[key],
          p = stage.profile;
        assert.equal(stage.poseBytes, 0);
        assert(stage.retainedScene && stage.retainedChecks > 0);
        if (kernel) {
          assert.equal(s.observedTick, s.tick);
          assert.equal(stage.transferBytes, 0);
          assert.equal(stage.summaryBytes, (count / 100) * 32);
          assert.equal(p.kernel.instances, s.submitted);
          assert.equal(p.kernel.dispatches, 100);
          assert.equal(p.kernel.reportBytes, stage.summaryBytes);
          assert.equal(p.kernel.seedBytes + p.kernel.controlBytes, 0);
          assert.equal(p.planarInstances + p.denseInstances, 0);
          assert.equal(p.streamByteStats.zero, 100);
          assert.equal(p.streamByteStats.total, 0);
        } else {
          assert.equal(stage.summaryBytes, 72);
          assert.equal(p.planarInstances + p.denseInstances, s.submitted);
          assert.equal(p.kernel.dispatches, 0);
        }
      }
      const mean = (run) =>
        Object.values(run.stages).reduce((sum, x) => sum + x.workMs.mean, 0) / 4;
      rows.push({
        kind,
        count,
        os,
        nativeMs: +mean(gpu).toFixed(3),
        webViewMs: +mean(three).toFixed(3),
        reductionPct: +((1 - mean(gpu) / mean(three)) * 100).toFixed(1),
        dayMs: +gpu.stages.all.workMs.mean.toFixed(3),
        sampledPoseB: Object.values(gpu.stages).reduce(
          (a, q) => a + q.profile.streamByteStats.total,
          0,
        ),
      });
    }
  }
const sustained = mobileReport(read('sustained', 'sustained/ios-simulator/compare.json'));
assert(sustained.cycles >= 2 && sustained.modes.gpu.kernel.totals.uploadBytes === 0);
{
  assert.deepEqual(sustained, read('sustained-summary', 'sustained-summary.json'));
  const { cases } = read('sdk', 'sdk/report.json');
  for (const host of ['macos', 'webgpu']) {
    assert.deepEqual(cases.sensors[host], { count: 257, steps: 3, readbacks: 2 });
  }
  for (const example of [cases.stars, cases.lanes]) {
    for (const host of ['macos', 'webgpu']) {
      assert.equal(example[host].steadyInstanceBytes, 0);
      assert(example[host].motion.changed > 0);
    }
    assert.equal(example.crossHost.start.changed + example.crossHost.end.changed, 0);
  }
}
console.table(rows);
