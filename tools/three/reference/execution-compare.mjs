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
  const [, , before, after] = process.argv;
  assert(before && after, 'Use execution-compare.mjs BEFORE_DIR AFTER_DIR');
  console.log(JSON.stringify(compareExecution(await load(before), await load(after)), null, 2));
}
