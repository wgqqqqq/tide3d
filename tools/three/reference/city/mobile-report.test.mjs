import assert from 'node:assert/strict';
import test from 'node:test';
import { mobileReport } from './mobile-report.mjs';

// Synthetic, independent records for each mode. No device or persisted capture needed.
function capture(simulator = true) {
  const runs = {};
  for (const mode of ['gpu', 'three', 'parallel']) {
    const run = (runs[mode] = {
      mode,
      platform: simulator ? 'ios-simulator' : 'ios-device',
      cycles: 2,
      states: [],
      stages: {},
    });
    if (!simulator) run.device = { kind: 'physical', model: 'iPhone', os: '26.0' };
    for (let i = 0; i < 8; i++) {
      const phase = i % 4;
      const key = ['all', 'cull', 'window', 'open'][phase] + (i < 4 ? '' : '-2');
      const submitted = phase === 2 ? 100 : 10000;
      run.states.push({
        capture: key,
        tick: 120 * (i + 1),
        count: 10000,
        cycles: 2,
        width: 1024,
        height: 768,
        shots: simulator,
        submitted,
        visible: submitted,
        violations: 0,
        stranded: 0,
        closed: phase === 1 || phase === 2,
        night: phase === 3,
        delivered: 1 + i,
        moving: 9200,
        rerouted: i,
      });
      const point = (run.stages[key] = {
        hostMs: 2000 * (i + 1),
        hostProcess: {
          simulator,
          lowPowerMode: i > 3,
          thermalState: i > 3 ? 'fair' : 'nominal',
          rssKiB: 1000 + i,
          peakRssKiB: 1100 + i,
          footprintKiB: 800 + i,
          cpuUs: 100000 * (i + 1),
        },
        cadence: { samples: 100, p99Ms: 30, over25Ms: 2, over50Ms: 1, workP99Ms: 10 },
        workMs: { mean: i + 1, p99: 10 },
      });
      if (mode !== 'three') point.profile = { streamByteStats: { total: 100 * i, mean: i } };
    }
  }
  return runs;
}

test('aggregates both cycles and limits process deltas to the checkpoint span', () => {
  const report = mobileReport(capture());
  const { gpu, three } = report.modes;
  assert.equal(gpu.samples, 800);
  assert.equal(gpu.checkpointWallMs, 14000);
  assert.equal(gpu.checkpointHostCpuMs, 700);
  assert.equal(gpu.peakSampledRssKiB, 1007);
  assert.equal(gpu.peakSampledFootprintKiB, 807);
  assert.deepEqual(gpu.thermalStates, ['nominal', 'fair']);
  assert.deepEqual(gpu.lowPowerModes, [false, true]);
  assert.equal(gpu.intervalOver25Ms, 16);
  assert.equal(gpu.intervalOver50Ms, 8);
  assert.deepEqual(
    gpu.perCycle.map((s) => s.workMeanMs),
    [2.5, 6.5],
  );
  assert.deepEqual(
    gpu.perCycle.map((s) => s.instancePayloadBytes),
    [600, 2200],
  );
  assert.equal(three.perCycle[0].instancePayloadBytes, null);
  for (const k of ['presentedFps', 'energyJ', 'gpuHardwareMs']) assert.equal(report[k], null);
});

test('requires agreement between platform, device metadata, host build and process samples', () => {
  assert.throws(() => mobileReport(capture(), true), /Physical iPhone/);
  assert.deepEqual(mobileReport(capture(false), true).device, { model: 'iPhone', os: '26.0' });
  for (const alter of [
    (r) => delete r.gpu.device,
    (r) => (r.parallel.device.os = '26.1'),
    (r) => (r.three.stages['open-2'].hostProcess.simulator = true),
    (r) => Object.values(r).forEach((run) => (run.device.kind = 'simulator')),
    (r) => Object.values(r).forEach((run) => (run.device.model = '')),
    (r) => Object.values(r).forEach((run) => run.states.forEach((s) => (s.shots = true))),
  ]) {
    const runs = capture(false);
    alter(runs);
    assert.throws(() => mobileReport(runs, true), assert.AssertionError);
  }
});

test('rejects missing, malformed or decreasing telemetry, including across cycles', () => {
  for (const [key, bad] of Object.entries({
    cpuUs: [null, 0, 400000, 1, '500000', Infinity],
    rssKiB: [1.2, -1, 2000, '1000'],
    peakRssKiB: [1102, null],
    footprintKiB: [-2, undefined],
    thermalState: ['hot', undefined],
    lowPowerMode: [0, undefined],
  })) {
    for (const value of bad) {
      const runs = capture();
      runs.three.stages['all-2'].hostProcess[key] = value;
      assert.throws(() => mobileReport(runs), assert.AssertionError, key);
    }
  }
});

test('rejects invalid timing, counts and mismatched workloads even in an optional mode', () => {
  for (const alter of [
    (r) => delete r.three,
    (r) => (r.parallel.platform = 'macos'),
    (r) => (r.parallel.cycles = 1),
    (r) => r.parallel.states[0].width++,
    (r) => delete r.parallel.stages.window,
    (r) => (r.parallel.stages['all-2'].hostMs = 8000),
    (r) => (r.parallel.stages.open.hostMs = Infinity),
    (r) => (r.parallel.stages.cull.workMs.mean = '1'),
    (r) => delete r.parallel.stages.all.cadence.over50Ms,
    (r) => (r.parallel.stages.all.cadence.over25Ms = 2.5),
    (r) => (r.parallel.stages.all.cadence.p99Ms = 51),
    (r) => (r.parallel.stages.all.cadence.samples = 99),
    (r) => delete r.parallel.stages.all.profile.streamByteStats.total,
    (r) => Object.values(r).forEach((run) => delete run.states[0].visible),
    (r) => Object.values(r).forEach((run) => (run.states[4].tick = 120)),
    (r) => Object.values(r).forEach((run) => run.states.forEach((s) => delete s.count)),
  ]) {
    const runs = capture();
    alter(runs);
    assert.throws(() => mobileReport(runs), assert.AssertionError);
  }
});
