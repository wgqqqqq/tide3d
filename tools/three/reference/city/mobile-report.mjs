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
