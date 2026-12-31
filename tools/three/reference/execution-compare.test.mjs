import assert from 'node:assert/strict';
import test from 'node:test';
import { compareCameras, compareExecution, compareRounds } from './execution-compare.mjs';

function reports() {
  const host = (name) => ({
    input: 'input', quality: 'bloom', host: name, engineId: 'engine', buildId: 'game',
    frames: 482, warmup: 30, size: [640, 400], sampleFrames: [1, 482],
    samples: ['start', name + '-canvas'],
    gameplay: name + '-state', tape: { changes: 4, sha256: name },
    adapter: name, browser: 'browser',
    workload: { draws: 'calls', triangles: 'faces', callsPerFrame: 5,
      finalPng: name === 'web' ? 'screenshot' : 'macos-canvas' },
    passMeans: [{}, {}, {}, {}, {}],
    runs: [...'ABCBCACAB'].map((mode, i) => ({
      mode, renderMs: 0.75, stepOrApplyMs: 0.25, cpuMs: { mean: ({ A: 4, B: 3, C: 1 })[mode] }, fps: i + 1,
    })),
  });
  return { macos: host('macos'), web: host('web') };
}

test('execution comparison separates encoders and separates the diagnostic paths', () => {
  const before = reports(), after = reports();
  after.web.buildId = after.macos.buildId = 'newer';
  after.web.runs[1].cpuMs.mean = 100;
  const metrics = compareExecution(before, after);
  assert.equal(metrics.web.after.preparationGapMs, 2);
  assert.equal(metrics.macos.after.modes.A.fps, 6);
});

test('execution comparison rejects visual, workload, bundle and sampling drift', () => {
  for (const edit of [
    (x) => x.samples[0] = 'different',
    (x) => x.workload.finalPng = 'different',
    (x) => x.workload.triangles = 'different',
    (x) => x.buildId = 'other bundle',
    (x) => x.tape.changes++,
    (x) => x.gameplay = 'other state',
    (x) => x.runs.pop(),
    (x) => x.frames--,
    (x) => x.browser = 'other browser',
  ]) {
    const after = reports();
    edit(after.web);
    assert.throws(() => compareExecution(reports(), after));
  }
});

test('two rounds pool individual means only after checking cross-round identity', () => {
  const first = reports(), repeat = reports();
  repeat.web.runs[1].cpuMs.mean = 8;
  repeat.web.runs[3].cpuMs.mean = 9;
  repeat.web.runs[8].cpuMs.mean = 50;
  const pair = compareRounds(first, first, repeat, repeat).web;
  assert.equal(pair.after.mode.B.medianCPU, 5.5);
  assert.equal(pair.after.preparationGapMs, 4.5);
  assert.equal(pair.after.mode.C.medianRender, null);
  for (const field of ['buildId', 'engineId', 'gameplay']) {
    const drift = reports();
    drift.web[field] = drift.macos[field] = 'changed';
    assert.throws(() => compareRounds(first, first, drift, drift), /Mismatch/);
  }
});

test('paired diagnostics preserve idle packets, missing counters and initial uploads separately', () => {
  const before = reports(), after = reports();
  after.web.queueSubmits = 3;
  after.web.passMeans[1].passBytes = 0;
  after.web.passTotals = [{}, { passBytes: 76 }, {}, {}, { textureBytes: 512 }];
  const metrics = compareExecution(before, after).web.after.traffic;
  assert.deepEqual(metrics.meanPacketBytes, [null, 0, null, null, null]);
  assert.deepEqual(metrics.totalPacketBytes, [null, 76, null, null, null]);
  assert.equal(metrics.totalTextureBytes.at(-1), 512);
  assert.equal(metrics.queueSubmits, 3);
  const { observations } = compareRounds(before, after, before, after).web.after;
  assert.deepEqual(observations[1].traffic, metrics);
  after.web.passTotals.pop();
  assert.throws(() => compareExecution(before, after));
});

test('camera comparisons preserve interleaving, separate means and reject unmatched runs', () => {
  const capture = (buildId, mean) => ({
    ...reports().macos, runs: [], buildId,
    cameraTimings: { elapsedMs: { mean, p50: 0.5, p95: 3 } },
  });
  const a = capture('a', 1), b = capture('b', 2);
  const paired = compareCameras([a, b, b, capture('a', 2)]);
  assert.deepEqual(paired.order, ['old1', 'new1', 'new2', 'old2']);
  assert.deepEqual(paired.old.medianMS.elapsedMs, { p50: 0.5, p95: 3, mean: 1.5 });
  for (const samples of [[a, b, b], [a, a], [a, b, capture('c', 1), a],
    [a, { ...b, samples: ['changed', 'macos-canvas'] }], [a, capture('b', NaN)]])
    assert.throws(() => compareCameras(samples));
});
