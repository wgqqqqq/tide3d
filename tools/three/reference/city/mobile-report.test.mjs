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

function kernelCapture() {
  const runs = capture();
  for (const { capture: key, submitted } of runs.gpu.states) {
    const stage = runs.gpu.stages[key];
    stage.summaryBytes = 3200;
    stage.poseBytes = 0;
    stage.profile = {
      streamByteStats: { total: 0, mean: 0 },
      meanMs: { streamUpload: 0.125 },
      kernel: {
        instances: submitted,
        dispatches: 100,
        seedBytes: 0,
        controlBytes: 0,
        reportBytes: 3200,
      },
    };
  }
  return runs;
}

test('absent or entirely idle kernel counters preserve previous summaries', () => {
  const runs = capture();
  const old = mobileReport(runs);
  for (const stage of Object.values(runs.gpu.stages)) {
    stage.profile.kernel = {
      instances: 0,
      dispatches: 0,
      seedBytes: 0,
      controlBytes: 0,
      reportBytes: 0,
    };
  }
  assert.deepEqual(mobileReport(runs), old);
});

test('keeps kernel clock, writes and observations separate across cycles', () => {
  const runs = kernelCapture();
  runs.gpu.stages.all.profile.kernel.seedBytes = 1024;
  runs.gpu.stages['cull-2'].profile.kernel.controlBytes = 16;
  const { gpu, three, parallel } = mobileReport(runs).modes;
  assert(!three.kernel && !parallel.kernel);
  assert.deepEqual(gpu.kernel.totals, {
    samples: 800,
    dispatches: 800,
    seedBytes: 1024,
    controlBytes: 16,
    uploadBytes: 1040,
    reportBytes: 25600,
    cpuSubmitMs: 100,
  });
  assert.deepEqual(gpu.kernel.stages.window, {
    samples: 100,
    instances: 100,
    dispatches: 100,
    seedBytes: 0,
    controlBytes: 0,
    uploadBytes: 0,
    reportBytes: 3200,
    cpuSubmitMs: 12.5,
  });
  assert.equal(gpu.kernel.stages['cull-2'].uploadBytes, 16);
  assert.equal(gpu.kernel.stages['open-2'].instances, 10000);
  assert.equal(gpu.perCycle[0].instancePayloadBytes, 0);
  // A different report width must agree with the observed packet, not a constant.
  for (const stage of Object.values(runs.gpu.stages)) {
    stage.profile.kernel.reportBytes = stage.summaryBytes = 72;
  }
  assert.equal(mobileReport(runs).modes.gpu.kernel.totals.reportBytes, 8 * 72);
});

test('rejects fabricated dispatch, transfer or clock counters', () => {
  for (const alter of [
    (s) => delete s.profile.kernel,
    (s) => (s.profile.kernel = null),
    (s) => (s.profile.kernel.instances = 10000),
    (s) => (s.profile.kernel.dispatches = 99),
    (s) => (s.profile.kernel.dispatches = 0),
    (s) => (s.profile.kernel.seedBytes = 3),
    (s) => (s.profile.kernel.controlBytes = -4),
    (s) => (s.profile.kernel.seedBytes = Number.MAX_SAFE_INTEGER - 3),
    (s) => (s.profile.kernel.reportBytes = s.summaryBytes = 0),
    (s) => (s.summaryBytes = 4),
    (s) => (s.poseBytes = 64),
    (s) => (s.profile.streamByteStats = { total: 6400, mean: 64 }),
    (s) => (s.profile.meanMs.streamUpload = Infinity),
    (s) => (s.profile.meanMs.streamUpload = s.workMs.mean + 1),
    (s) => delete s.profile.kernel.controlBytes,
  ]) {
    const runs = kernelCapture();
    runs.gpu.stages.all.profile.kernel.controlBytes = 16;
    alter(runs.gpu.stages['window-2']);
    assert.throws(() => mobileReport(runs), assert.AssertionError);
  }
  const runs = kernelCapture();
  runs.three.stages.all.profile = runs.gpu.stages.all.profile;
  assert.throws(() => mobileReport(runs), assert.AssertionError);
});

test('a declared kernel trial requires current observations and matching counters', () => {
  const runs = kernelCapture();
  delete runs.parallel;
  for (const run of Object.values(runs)) {
    for (const state of run.states) {
      state.kernel = true;
      state.observedTick = state.tick;
    }
  }
  assert.equal(mobileReport(runs).modes.gpu.kernel.totals.dispatches, 800);
  runs.gpu.states[1].observedTick--;
  assert.throws(() => mobileReport(runs), /Stale kernel observation/);
  runs.gpu.states[1].observedTick++;
  for (const point of Object.values(runs.gpu.stages)) delete point.profile.kernel;
  assert.throws(() => mobileReport(runs), /telemetry absent/);
});
