// Inspect a sustained mobile capture without connecting to the device.
// node tools/three/reference/city/mobile-report.mjs <compare.json> [--physical]
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

const positiveInteger = (n) => Number.isSafeInteger(n) && n > 0;
const positive = (n) => Number.isFinite(n) && n > 0;

function checkWindow(point, previous, simulator, native, where) {
  assert(point?.hostProcess && point.cadence && point.workMs, where);
  const { cadence, hostProcess: p, workMs, hostMs } = point;
  assert.equal(p.simulator, simulator, where);
  assert.equal(typeof p.lowPowerMode, 'boolean', where);
  assert(['nominal', 'fair', 'serious', 'critical'].includes(p.thermalState), where);
  for (const key of ['rssKiB', 'peakRssKiB', 'footprintKiB', 'cpuUs']) {
    assert(positiveInteger(p[key]), where + ' invalid ' + key);
  }
  assert(p.peakRssKiB >= p.rssKiB, where);
  assert(positive(hostMs), where);
  if (previous) {
    assert(hostMs > previous.hostMs, where + ' host time did not advance');
    assert(p.cpuUs > previous.hostProcess.cpuUs, where + ' CPU time did not advance');
    assert(p.peakRssKiB >= previous.hostProcess.peakRssKiB, where + ' RSS peak decreased');
  }

  assert.equal(cadence.samples, 100, where);
  assert(positive(cadence.p99Ms), where);
  const { over25Ms, over50Ms } = cadence;
  assert(Number.isInteger(over25Ms) && Number.isInteger(over50Ms), where);
  assert(0 <= over50Ms && over50Ms <= over25Ms && over25Ms <= cadence.samples, where);
  // With 100 samples the nearest-rank p99 is the second-largest interval.
  assert.equal(cadence.p99Ms > 25, over25Ms >= 2, where);
  assert.equal(cadence.p99Ms > 50, over50Ms >= 2, where);
  assert(positive(workMs.mean) && positive(workMs.p99), where);
  assert.equal(cadence.workP99Ms, workMs.p99, where);
  if (native) {
    const bytes = point.profile?.streamByteStats;
    assert(bytes && Number.isSafeInteger(bytes.total) && bytes.total >= 0, where);
    assert.equal(bytes.mean, bytes.total / cadence.samples, where);
  }
}

// Pocket City's sampled GPU path uses one kernel per callback and observes
// its report once at the end of each window. No packet layout is assumed.
function kernelReport(run, samples) {
  const keys = ['instances', 'dispatches', 'seedBytes', 'controlBytes', 'reportBytes'];
  let active = false;
  for (const [i, point] of samples.entries()) {
    const kernel = point.profile?.kernel;
    if (kernel === undefined) continue;
    const where = run.mode + ' ' + run.states[i].capture + ' kernel';
    for (const key of keys) {
      const n = kernel?.[key];
      assert(Number.isSafeInteger(n) && n >= 0, where + ' invalid ' + key);
      if (key.endsWith('Bytes')) assert.equal(n % 4, 0, where + ' misaligned ' + key);
    }
    if (!kernel.dispatches) {
      assert(
        keys.every((key) => kernel[key] === 0),
        where + ' activity without dispatch',
      );
    } else {
      assert.notEqual(run.mode, 'three', where);
      active = true;
    }
  }
  if (run.mode !== 'three' && run.states.some((s) => s.kernel)) {
    assert(active, run.mode + ' kernel telemetry absent');
  }
  if (!active) return;

  const totals = {
    samples: 0,
    dispatches: 0,
    seedBytes: 0,
    controlBytes: 0,
    uploadBytes: 0,
    reportBytes: 0,
    cpuSubmitMs: 0,
  };
  const stages = {};
  for (const [i, point] of samples.entries()) {
    const { capture, submitted } = run.states[i];
    const where = run.mode + ' ' + capture + ' kernel';
    const { kernel, streamByteStats, meanMs } = point.profile;
    const n = point.cadence.samples;
    assert.notEqual(run.states[i].kernel, false, where + ' mode mismatch');
    assert(kernel, where + ' missing window');
    assert.equal(kernel.dispatches, n, where + ' dispatch count');
    assert.equal(kernel.instances, submitted, where + ' submitted instances');
    assert(positiveInteger(kernel.reportBytes), where + ' missing observation');
    assert.equal(kernel.reportBytes, point.summaryBytes, where + ' observation bytes');
    assert.equal(point.poseBytes, 0, where + ' unexpected JS poses');
    assert.equal(streamByteStats.total, 0, where + ' unexpected CPU pose stream');
    const ms = meanMs?.streamUpload;
    assert(
      Number.isFinite(ms) && ms >= 0 && ms <= point.workMs.mean + 0.002,
      where + ' CPU submit',
    );
    const stage = (stages[capture] = {
      samples: n,
      instances: kernel.instances,
      dispatches: kernel.dispatches,
      seedBytes: kernel.seedBytes,
      controlBytes: kernel.controlBytes,
      uploadBytes: kernel.seedBytes + kernel.controlBytes,
      reportBytes: kernel.reportBytes,
      cpuSubmitMs: ms * n,
    });
    for (const key of Object.keys(totals)) {
      totals[key] += stage[key];
      assert(
        key === 'cpuSubmitMs' ? Number.isFinite(totals[key]) : Number.isSafeInteger(totals[key]),
        where + ' total overflow for ' + key,
      );
    }
  }
  return {
    scope: 'Final 100 callbacks per 120-step stage. Instances describe the final callback only.',
    traffic:
      'Upload counts seeds and controls. Report counts GPU readback. Excludes device-local writes, view data and unsampled callbacks.',
    timing:
      'CPU submit is streamUpload wall time. Work includes the checkpoint wait. GPU execution and readback time are not isolated.',
    totals,
    stages,
  };
}

export function mobileReport(runs, physical = false) {
  const { gpu, three } = runs;
  assert(gpu && three, 'Both GPUView and WKWebView trials are required');
  assert(['ios-device', 'ios-simulator'].includes(gpu.platform), 'Expected mobile capture');
  const simulator = gpu.platform === 'ios-simulator';
  if (physical) assert(!simulator, 'Physical iPhone data required');
  const cycles = gpu.cycles;
  assert(Number.isSafeInteger(cycles) && cycles >= 1 && cycles <= 120);
  assert(Array.isArray(gpu.states) && gpu.states.length === cycles * 4);
  const { count, width, height } = gpu.states[0];
  assert([10000, 100000].includes(count));
  assert(positiveInteger(width) && positiveInteger(height));
  const result = {
    platform: gpu.platform,
    cycles,
    count,
    width,
    height,
    // Host intervals cover the UI callback timeline. Neither rusage nor RSS
    // accounts for the other processes that run WKWebView.
    presentedFps: null,
    energyJ: null,
    gpuHardwareMs: null,
    modes: {},
  };
  if (simulator) {
    assert.equal(gpu.device, undefined, 'Unexpected device metadata on a simulator');
  } else {
    const { kind, model, os } = gpu.device ?? {};
    assert(kind === 'physical' && typeof model === 'string' && model.trim().length > 0);
    assert(typeof os === 'string' && os.trim().length > 0);
    result.device = { model, os };
  }

  // Check the workload once. All variants must reproduce it exactly.
  for (const [i, state] of gpu.states.entries()) {
    const phase = i % 4;
    const cycle = Math.floor(i / 4) + 1;
    assert.equal(
      state.capture,
      ['all', 'cull', 'window', 'open'][phase] + (cycle === 1 ? '' : '-' + cycle),
    );
    assert.equal(state.tick, 120 * (i + 1));
    assert.equal(state.kernel, gpu.states[0].kernel);
    if (state.kernel !== undefined) assert.equal(typeof state.kernel, 'boolean');
    if (state.kernel) assert.equal(state.observedTick, state.tick, 'Stale kernel observation');
    assert.equal(state.cycles, cycles);
    assert.equal(state.shots, simulator, 'Host screenshot setting disagrees with platform');
    assert.equal(state.count, count);
    assert.equal(state.width, width);
    assert.equal(state.height, height);
    assert.equal(state.submitted, phase === 2 ? 100 : count);
    assert.equal(state.visible, state.submitted);
    assert.equal(state.violations, 0);
    assert.equal(state.stranded, 0);
    assert.equal(state.closed, phase === 1 || phase === 2);
    assert.equal(state.night, phase === 3);
    assert(
      positiveInteger(state.moving) &&
        state.moving <= count &&
        state.moving > count * (i < 4 ? 0.8 : 0.5),
    );
    assert(
      positiveInteger(state.delivered) && state.delivered > (gpu.states[i - 1]?.delivered ?? 0),
    );
  }
  assert(positiveInteger(gpu.states[2].rerouted));
  for (const [mode, run] of Object.entries(runs)) {
    assert.equal(run.mode, mode);
    assert.equal(run.platform, gpu.platform);
    assert.deepEqual(run.states, gpu.states);
    assert.equal(run.cycles, cycles);
    assert.deepEqual(run.device, gpu.device, 'Mismatched device metadata');
    assert.equal(Object.keys(run.stages).length, run.states.length);
    const samples = [];
    for (const { capture } of run.states) {
      const point = run.stages[capture];
      checkWindow(point, samples.at(-1), simulator, mode !== 'three', mode + ' ' + capture);
      samples.push(point);
    }
    const sum = (rows, fn) => rows.reduce((a, r) => a + fn(r), 0);
    const peak = (key) => Math.max(...samples.map((p) => p.hostProcess[key]));
    const first = samples[0],
      last = samples.at(-1);
    result.modes[mode] = {
      samples: samples.length * 100,
      intervalOver25Ms: sum(samples, (s) => s.cadence.over25Ms),
      intervalOver50Ms: sum(samples, (s) => s.cadence.over50Ms),
      worstWindowP99Ms: Math.max(...samples.map((s) => s.cadence.p99Ms)),
      peakSampledRssKiB: peak('rssKiB'),
      peakSampledFootprintKiB: peak('footprintKiB'),
      // Only the time between the first and last checkpoint is counted.
      checkpointWallMs: last.hostMs - first.hostMs,
      checkpointHostCpuMs: (last.hostProcess.cpuUs - first.hostProcess.cpuUs) / 1000,
      thermalStates: [...new Set(samples.map((s) => s.hostProcess.thermalState))],
      lowPowerModes: [...new Set(samples.map((s) => s.hostProcess.lowPowerMode))],
      perCycle: Array.from({ length: cycles }, (_, i) => {
        const rows = samples.slice(i * 4, i * 4 + 4);
        return {
          cycle: i + 1,
          workMeanMs: sum(rows, (s) => s.workMs.mean) / 4,
          instancePayloadBytes:
            mode === 'three' ? null : sum(rows, (s) => s.profile.streamByteStats.total),
          intervalOver25Ms: sum(rows, (s) => s.cadence.over25Ms),
        };
      }),
    };
    const kernel = kernelReport(run, samples);
    if (kernel) result.modes[mode].kernel = kernel;
  }
  return result;
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [, , path, flag] = process.argv;
  assert(
    path && (!flag || flag === '--physical') && process.argv.length <= 4,
    'Pass compare.json [--physical]',
  );
  console.log(
    JSON.stringify(mobileReport(JSON.parse(readFileSync(path)), flag === '--physical'), null, 2),
  );
}
