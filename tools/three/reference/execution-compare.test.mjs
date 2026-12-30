import assert from 'node:assert/strict';
import test from 'node:test';
import { compareExecution } from './execution-compare.mjs';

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
      mode, cpuMs: { mean: ({ A: 4, B: 3, C: 1 })[mode] }, fps: i + 1,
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
