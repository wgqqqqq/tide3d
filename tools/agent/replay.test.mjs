import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareCheckpoints, measure } from './replay.mjs';

function sample() {
  return {
    frames: 4,
    steppedFrames: 4,
    backend: 'WebGPU',
    starts: [0, 31, 56, 85],
    draws: [3, 2, 2, 2],
    triangles: [90, 80, 40, 40],
    stepMs: [2, 2, 1, 3],
    logicMs: 8,
    cpuMs: { samples: [20, 3, 4, 5] },
    queueMs: { samples: [30, 4, 10, 20] },
  };
}

test('separate queue completion, deadline misses and gaps, including the cold frame', () => {
  const row = measure(sample(), 4);
  assert.equal(row.elapsedMs, 105);
  assert.equal(row.logicMs.mean, 2);
  assert.equal(row.cpuMs.median, 4.5);
  assert.equal(row.waitMs.mean, 8);
  assert.equal(row.fullMs.mean, 16);
  assert.equal(row.fullMs.p95, 30);
  assert.equal(row.overBudget, 2); // ticks 1 and 4, no gap after the last frame
  assert.equal(row.intervalMs.median, 29);
  assert.equal(row.longIntervals, 2); // 25 ms itself is not a long interval
  assert.equal(row.longAfterOverBudget, 1);
  assert.deepEqual(
    row.longest.map((v) => [v.tick, v.afterCompletionMs]),
    [
      [1, 1],
      [3, 19],
    ],
  );
  assert.equal(row.submitMs, null);
  assert.equal(row.gpuTimestampMs, null);
});

test('reject repeated views, missing work, overlapping frames and incomplete host data', () => {
  for (const invalid of [
    { steppedFrames: 3 },
    { starts: [0, 29, 55, 78] },
    { draws: [2, 2, 0, 2] },
    { triangles: [10, 10, 10] },
    { backend: 'Metal' },
    { stepMs: [1, 2, 3, 4] },
    { cpuMs: { samples: [1, 2, 3, 4] } },
    { queueMs: { samples: [10, 10, 10, 10] } },
  ])
    assert.throws(() => measure({ ...sample(), ...invalid }, 4));
});

test('native queue submit time is contained in the CPU interval', () => {
  const native = {
    ...sample(),
    backend: 'Metal',
    callbackMs: [16, 2, 2, 4],
    submitMs: [1, 0.5, 0.5, 0.5],
  };
  assert.equal(measure(native, 4).submitMs.mean, 0.625);
  native.submitMs[1] = 4;
  assert.throws(() => measure(native, 4));
});

test('allow decimal rounding while preserving integers, keys and state transitions', () => {
  const expected = { tick: 55, value: 11.091666666666669, flags: [true, 'ready'] };
  const rounded = { ...expected, value: 11.091666666666667 };
  const diff = compareCheckpoints([rounded], [expected]);
  assert.equal(diff.count, 1);
  assert.equal(diff.path, 'checkpoints.0.value');
  for (const patch of [
    { value: expected.value + 1e-12 },
    { tick: 55.00000000000001 },
    { flags: [true, 'active'] },
    { flags: { 0: true, 1: 'ready' } },
    { extra: 0 },
  ])
    assert.throws(() => compareCheckpoints([{ ...expected, ...patch }], [expected]));
});

test('measure one simulation step per serial frame and compute paired callback remainders', () => {
  const data = sample();
  data.callbackMs = [16, 3, 3, 5];
  data.renderPhases = [12, 0, 1, 1].map((renderMs) => ({
    renderMs, materialMs: 0.5, overlayMs: 0.25,
  }));
  const report = measure(data, 4);
  assert.equal(report.replayLagMs, 38.3333);
  assert.equal(report.breakdown.otherCallbackMs.median, 0.25);
  assert.equal(report.breakdown.classifyMs, null);
  data.renderPhases.pop();
  assert.throws(() => measure(data, 4));
});

test('distinguish prewarm, first frame and later raster pipeline allocations', () => {
  const prewarm = { elapsedMs: 7, rasterPipelineCreations: 2, rasterPipelineCount: 2 };
  const profile = {
    ...sample(),
    prewarm,
    rasterPipelineCreations: [1, 0, 2, 0],
    rasterPipelineCount: [3, 3, 5, 5],
    worldPatchRows: [0, 3, 3, 4],
  };
  const report = measure(profile, 4);
  assert.equal(report.worldPatchRows.median, 3);
  assert.deepEqual(report.pipelines, {
    prewarm,
    firstCreations: 1,
    laterCreations: 2,
    lastCount: 5,
  });
  profile.rasterPipelineCount.pop();
  assert.throws(() => measure(profile, 4));
});
