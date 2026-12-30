import assert from 'node:assert/strict';
import test from 'node:test';
import { bridgeCosts, frameCosts, pipelineCosts } from './frame-costs.mjs';

test('costs account for coincident CPU and wait samples with scoped uploads', () => {
  const profile = {
    cpuMs: { samples: [10, 2, 1, 4, 1] },
    queueMs: { samples: [15, 3, 1, 4, 7] },
    callbackMs: [2, 1, 1, 2, 1],
    submitMs: [0, 0.25, 0, 0.5, 0],
    frameUploads: [null, null, [1, 1, 2, 1, 3, 1, 0, 0, 0, 0, 32, 2], null, null],
    colorPassMs: [8, 1, null, 0, 2],
  };
  const result = frameCosts(profile, 1);
  assert.deepEqual(result.middleHalf, {
    frames: 2,
    fullMs: 3.5,
    cpuMs: 3,
    waitMs: 0.5,
    callbackMs: 1.5,
    hostEncodeMs: 1.125,
    submitMs: 0.375,
  });
  assert.equal(result.uploads.measuredFrames, 1);
  assert.deepEqual(result.uploads.texture, { bytes: 32, writes: 2 });
  assert.deepEqual(result.colorPass, { frames: 2, meanMs: 1.5 });
  assert.equal(
    frameCosts({ cpuMs: profile.cpuMs, queueMs: profile.queueMs }, 0).mean.callbackMs,
    null,
  );
  assert.throws(() => frameCosts({ ...profile, submitMs: [0] }, 0));
  assert.throws(() =>
    frameCosts({ ...profile, queueMs: profile.cpuMs, callbackMs: [2, 1, 1, 4, 1] }, 0),
  );
});

test('bounded throughput counts startup and final drain exactly once', () => {
  const p = {
    starts: [0, 1, 4],
    cpuMs: { samples: [1, 2, 2] },
    pipeline: {
      maxInFlight: 2,
      peakTracked: 2,
      checks: 1,
      throttleMs: 1,
      drainMs: 4,
      elapsedMs: 10,
    },
  };
  assert.equal(pipelineCosts(p).framesPerSecond, 300);
  assert.deepEqual(pipelineCosts(p).startIntervalMs, { p50: 1, p95: 3 });
  assert.throws(() => pipelineCosts({ ...p, queueMs: p.cpuMs }));
  assert.throws(() => pipelineCosts({ ...p, pipeline: { ...p.pipeline, elapsedMs: 9 } }));
  assert.throws(() => pipelineCosts({ ...p, pipeline: { ...p.pipeline, peakTracked: 3 } }));
});

test('bridge breakdown conserves every callback and excludes startup from averages', () => {
  const row = { rustMs: 1, remainderMs: 2, calls: 3, groups: { tree: { ms: 1, calls: 3 } } };
  const p = { callbackMs: [6, 3], bridge: [{ ...row, remainderMs: 5 }, row] };
  const result = bridgeCosts(p, 1);
  assert.deepEqual(result.groups, row.groups);
  assert.equal(result.remainderMs, 2);
  assert.throws(() => bridgeCosts({ ...p, callbackMs: [6, 4] }, 1));
  assert.throws(() => bridgeCosts({ ...p, bridge: [row, { ...row, calls: 0 }] }, 0));
});
