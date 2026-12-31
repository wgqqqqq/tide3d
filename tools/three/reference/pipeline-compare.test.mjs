import { test } from 'node:test';
import assert from 'node:assert/strict';
import { comparePipelines } from './pipeline-compare.mjs';

function run(fps = 200) {
  return {
    game: 'sample', host: 'web', backend: 'WebGPU', adapter: 'device',
    engineId: 'a', buildId: 'b', drawHash: 'd', triangleHash: 't', png: 'p',
    mode: 'pipeline', ticks: 50, pilot: { steps: 50 }, cpuMs: { p50: 1, p95: 2 },
    pipeline: { frames: 50, framesPerSecond: fps, maxInFlight: 3,
      elapsedMs: 50000 / fps, cpuPerFrameMs: 1, throttlePerFrameMs: 2 },
  };
}

test('compare regular frames separately from split and grouped submission probes', () => {
  const groups = comparePipelines([run(100), run(300), run(220), run(180),
    { ...run(), queueProbe: 'split', queueSubmits: 150 },
    { ...run(), queueProbe: 'grouped', queueSubmits: 100 }, { ...run(260), buildId: 'c' }]);
  assert.deepEqual(groups.map((group) => group.medianFps), [200, 200, 200, 260]);
  assert.deepEqual(groups.map((group) => group.fps.length), [4, 1, 1, 1]);
});

test('reject mismatched gameplay, work, queue depth or timing', () => {
  for (const change of [
    (r) => r.pilot.steps--, (r) => r.png = 'different', (r) => r.triangleHash = 'other',
    (r) => r.pipeline.elapsedMs--, (r) => r.pipeline.maxInFlight--,
  ]) {
    const sample = run();
    change(sample);
    assert.throws(() => comparePipelines([run(), sample]));
  }
});

test('reject a missing checkpoint and unstable queue counts within one probe', () => {
  assert.throws(() => comparePipelines([{ ...run(), pilot: null }]), /checkpoint/);
  const a = { ...run(), queueProbe: 'grouped', queueSubmits: 2 };
  assert.throws(() => comparePipelines([a, { ...a, queueSubmits: 3 }]), /submission count/);
});

test('per-pass timers and matrix fallback probes never enter the ordinary median', () => {
  const groups = comparePipelines([run(100), { ...run(200), measureTimings: true },
    { ...run(300), immediateMatrices: true, instrumented: 'probe' }, run(80)]);
  assert.deepEqual(groups.map((r) => r.medianFps), [90, 200, 300]);
  assert.equal(groups[1].measureTimings, true);
  assert.equal(groups[2].instrumented, 'probe');
});

test('equal submission counts do not combine camera and presentation boundaries', () => {
  const sample = (queueProbe, first) => ({
    ...run(), queueProbe, queueSubmits: 101,
    queueTiming: {
      firstSubmitMs: { mean: first }, lastSubmitMs: { mean: 1 }, callbackMs: { mean: 2 },
    },
  });
  const camera = sample('camera', 0.25);
  const groups = comparePipelines([
    camera, sample('split', 0.875), sample('camera', 0.5), { ...camera, queueTiming: undefined },
  ]);
  assert.deepEqual(groups.map((g) => g.queueMeanMs?.firstSubmitMs), [0.375, 0.875, undefined]);
  assert.throws(() => comparePipelines([sample('camera', 2)]), /submit order/);
  assert.throws(() => comparePipelines([{ ...camera, queueProbe: undefined }]), /probe/);
});
