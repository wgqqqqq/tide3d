// Compare two independently built execution-abc directories. Only the
// diagnostic runs belong here. Publish ordinary release measurements separately.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { hash } from '../../agent/archive.mjs';

function equalFields(a, b, fields) {
  for (const key of fields) {
    assert.ok(a[key] != null, 'Missing ' + key);
    assert.deepEqual(a[key], b[key], 'Mismatch in ' + key);
  }
}

// Include intermediate passes in paired reports. Payload after warm-up
// and bytes over the entire run answer different questions: a resident
// filter can have a zero steady-state payload and a non-zero setup cost.
function passTraffic({ passMeans, passTotals, queueSubmits }) {
  if (passTotals) assert.equal(passTotals.length, passMeans.length);
  const payload = (rows) => rows?.map((p) => p.passBytes ?? null);
  return {
    queueSubmits,
    meanPacketBytes: payload(passMeans),
    totalPacketBytes: payload(passTotals),
    totalTextureBytes: passTotals?.map((p) => p.textureBytes ?? null),
  };
}

function summarize(report) {
  const { runs, frames, sampleFrames, samples, workload, passMeans, passTotals } = report;
  assert.equal(runs.map((r) => r.mode).join(''), 'ABCBCACAB');
  assert.equal(workload.callsPerFrame, 5);
  assert.equal(passMeans.length, workload.callsPerFrame);
  assert.equal(samples.length, sampleFrames.length);
  assert.equal(sampleFrames.at(-1), frames);
  // Browser samples use canvas.toDataURL, the final PNG uses a page
  // screenshot. Compare each with its own counterpart across versions.
  if (report.host === 'macos') assert.equal(samples.at(-1), workload.finalPng);
  const modes = {};
  for (const mode of 'ABC') {
    const rows = runs.filter((r) => r.mode === mode);
    const median = (field) => {
      const values = rows.map(field);
      assert(values.every((n) => Number.isFinite(n) && n > 0));
      return values.sort((a, b) => a - b)[1];
    };
    modes[mode] = { cpuMeanMs: median((r) => r.cpuMs.mean), fps: median((r) => r.fps) };
  }
  return {
    engineId: report.engineId,
    buildId: report.buildId,
    modes,
    preparationGapMs: +(modes.B.cpuMeanMs - modes.C.cpuMeanMs).toFixed(4),
    traffic: passTraffic(report),
    camera: passMeans[0],
    composite: passMeans.at(-1),
    cameraTotals: passTotals?.[0],
    compositeTotals: passTotals?.at(-1),
  };
}

export function compareExecution(before, after) {
  const output = {};
  const inputs = ['input', 'quality', 'frames', 'warmup', 'size', 'sampleFrames'];
  for (const pair of [before, after]) {
    equalFields(pair.macos, pair.web, [...inputs, 'engineId', 'buildId']);
    equalFields(pair.macos.workload, pair.web.workload, ['draws', 'triangles', 'callsPerFrame']);
  }
  for (const host of ['macos', 'web']) {
    const a = before[host], b = after[host];
    assert.equal(a.host, host);
    assert.equal(a.quality, 'bloom');
    // PNG encoders and non-integer JS values may differ across hosts.
    // Compare these strictly within the same host across both builds.
    equalFields(a, b, [...inputs, 'host', 'workload', 'samples', 'gameplay', 'tape', 'adapter']);
    if (host === 'web') equalFields(a, b, ['browser']);
    output[host] = { before: summarize(a), after: summarize(b) };
  }
  return output;
}

// Compare both run orders before pooling. Each order must match across
// versions, and each version must keep the same engine and bundle in both
// orders. Use six individual means, not an average of two medians.
export function compareRounds(before, after, repeatBefore, repeatAfter) {
  compareExecution(before, after);
  compareExecution(repeatBefore, repeatAfter);
  const output = {};
  for (const host of ['macos', 'web']) {
    const pair = output[host] = {};
    for (const [name, first, repeat] of [
      ['before', before[host], repeatBefore[host]],
      ['after', after[host], repeatAfter[host]],
    ]) {
      equalFields(first, repeat, [
        'engineId', 'buildId', 'gameplay', 'input', 'quality', 'frames', 'warmup', 'size',
        'sampleFrames', 'samples', 'workload', 'tape', 'adapter',
      ]);
      if (host === 'web') equalFields(first, repeat, ['browser']);
      const all = [...first.runs, ...repeat.runs];
      const mode = {};
      for (const key of 'ABC') {
        const rows = all.filter((r) => r.mode === key);
        const median = (read) => {
          const values = rows.map(read).sort((a, b) => a - b);
          assert.equal(values.length, 6);
          assert(values.every(Number.isFinite));
          return (values[2] + values[3]) / 2;
        };
        mode[key] = {
          cpuMeansMs: rows.map((r) => r.cpuMs.mean),
          medianCPU: median((r) => r.cpuMs.mean),
          medianStepOrApply: key === 'C' ? null : median((r) => r.stepOrApplyMs),
          medianRender: key === 'C' ? null : median((r) => r.renderMs),
        };
      }
      pair[name] = {
        engineId: first.engineId,
        buildId: first.buildId,
        mode,
        preparationGapMs: mode.B.medianCPU - mode.C.medianCPU,
        observations: [first, repeat].map((r) => ({
          camera: r.cameraMeans,
          traffic: passTraffic(r),
          passes: r.passMeans.map((p) => p.elapsedMs),
          cpuSync: r.passMeans[0].syncMs,
          queue: r.queueSubmits,
          matrices: r.passMeans.at(-1).passNativeMatrices,
        })),
      };
    }
  }
  return output;
}

// Keep per-run percentiles separate from the mean. The caller supplies the
// actual run order. The first distinct build is the baseline.
export function compareCameras(reports) {
  assert(reports.length > 0);
  const reference = reports[0];
  const result = { order: [] };
  const phases = Object.keys(reference.cameraTimings);
  assert.equal(reference.host, 'macos');
  assert(phases.includes('elapsedMs'));
  for (const r of reports) {
    equalFields(r, reference, ['host', 'adapter', 'quality', 'input', 'frames', 'warmup',
      'size', 'sampleFrames', 'samples', 'workload', 'gameplay']);
    assert.equal(r.samples.at(-1), r.workload.finalPng);
    assert.equal(r.sampleFrames.at(-1), r.frames);
    assert.equal(r.sampleFrames.length, r.samples.length);
    assert.equal(r.runs.length, 0, 'Use --camera captures only');
    assert(r.engineId && r.buildId);
    const key = !result.old || (result.old.engineId === r.engineId && result.old.buildId === r.buildId)
      ? 'old' : 'new';
    const { engineId, buildId, workload } = r;
    const group = result[key] ??= { engineId, buildId, workload, samples: [], medianMS: {} };
    equalFields(r, group, ['engineId', 'buildId']);
    result.order.push(key + group.samples.push(r.cameraTimings));
  }
  assert.equal(result.old.samples.length, result.new?.samples.length, 'Need two balanced builds');
  for (const group of [result.old, result.new]) {
    for (const phase of phases) {
      const values = group.medianMS[phase] = {};
      for (const metric of ['p50', 'p95', 'mean']) {
        const sorted = group.samples.map((s) => s[phase]?.[metric]).sort((a, b) => a - b);
        assert(sorted.every((n) => Number.isFinite(n) && n >= 0), phase);
        const mid = sorted.length >> 1;
        values[metric] = (sorted[mid] + sorted[(sorted.length - 1) >> 1]) / 2;
      }
    }
  }
  return result;
}

async function loadCamera(dir) {
  const path = join(dir, 'macos-bloom-camera');
  const report = JSON.parse(await readFile(path + '.json', 'utf8'));
  assert.equal(hash(await readFile(path + '.png')), report.workload.finalPng);
  return report;
}

async function load(directory) {
  const reports = {};
  for (const host of ['macos', 'web']) {
    const path = join(directory, host + '-bloom');
    const report = JSON.parse(await readFile(path + '.json', 'utf8'));
    assert.equal(hash(await readFile(path + '.png')), report.workload.finalPng);
    reports[host] = report;
  }
  return reports;
}

if (import.meta.main) {
  const dirs = process.argv.slice(2);
  if (dirs[0] === '--camera') {
    const reports = await Promise.all(dirs.slice(1).map(loadCamera));
    console.log(JSON.stringify(compareCameras(reports), null, 2));
  } else {
    assert(dirs.length === 2 || dirs.length === 4,
      'Use execution-compare.mjs BEFORE AFTER [REPEAT_BEFORE REPEAT_AFTER] or --camera DIR...');
    const compare = dirs.length === 4 ? compareRounds : compareExecution;
    console.log(JSON.stringify(compare(...await Promise.all(dirs.map(load))), null, 2));
  }
}
