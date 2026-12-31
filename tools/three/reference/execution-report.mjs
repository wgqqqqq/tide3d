// Summarize one pair of --abcd and --ad runs per host. Validate comparability
// before aggregating. The reported rate includes the first frame and GPU queue drain.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fourWay } from './execution-parity.mjs';

const [directory, quality = 'bloom'] = process.argv.slice(2);
const results = {};
let common;
for (const host of ['macos', 'web']) {
  const read = async (suffix) => JSON.parse(await readFile(
    join(directory, host + '-' + quality + '-' + suffix + '.json'), 'utf8',
  ));
  const diag = await read('abcd'), release = await read('ad');
  const { engineId, buildId, input, frames, warmup, size, sampleFrames } = diag;
  const { draws, triangles, callsPerFrame } = diag.workload;
  const shared = {
    engineId, buildId, input, quality, frames, warmup, size, sampleFrames, draws, triangles,
    callsPerFrame, states: diag.behavior.states,
  };
  common ??= shared;
  assert.deepEqual(shared, common);
  assert.equal(diag.host, host);
  assert.equal(diag.quality, quality);
  assert.equal(diag.samples.length, sampleFrames.length);
  assert.equal(diag.behavior.presentation.frames, frames);
  assert.equal(diag.behavior.updates, frames + 1);
  for (const sample of [diag, release]) {
    assert.equal(sample.behavior.render.adapter, sample.adapter);
    assert.equal(sample.passTotals.length, callsPerFrame);
    assert.deepEqual(sample.behavior.render.passTotals, sample.passTotals, host + ' pass traffic drift');
  }
  for (const k of ['engineId', 'buildId', 'input', 'host', 'quality', 'frames', 'warmup', 'size',
    'adapter', 'browser', 'sampleFrames', 'samples', 'gameplay', 'workload'])
    assert.deepEqual(diag[k], release[k], host + ' mismatch in ' + k);
  for (const k of ['updates', 'evaluated', 'writes', 'states', 'presentation'])
    assert.deepEqual(diag.behavior[k], release.behavior[k], host + ' behavior mismatch in ' + k);
  function summarize({ runs }, order) {
    assert.equal(runs.map(row => row.mode).join(''), order);
    return Object.fromEntries([...new Set(order)].sort().map(mode => {
      const rows = runs.filter(row => row.mode === mode);
      const median = get => {
        const values = rows.map(get).sort((a, b) => a - b);
        assert(values.every(v => Number.isFinite(v) && v >= 0));
        assert.equal(values.length, 4);
        return +((values[1] + values[2]) / 2).toFixed(5);
      };
      const cpu = median(r => r.cpuMs.mean);
      const fps = median(r => r.fps);
      assert(cpu > 0 && fps > 0);
      return [mode, {
        cpu, cpuP95: median(r => r.cpuMs.p95), fps,
        minFps: Math.min(...rows.map(r => r.fps)), maxFps: Math.max(...rows.map(r => r.fps)),
        ...(mode !== 'C' && { stepOrApply: median(r => r.stepOrApplyMs), render: median(r => r.renderMs) }),
      }];
    }));
  }
  const { render, ...behavior } = diag.behavior;
  results[host] = {
    adapter: diag.adapter, browser: diag.browser, behavior,
    camera: { A: diag.passTotals[0], D: render.passTotals[0] },
    diagnostic: summarize(diag, fourWay.join('')),
    release: summarize(release, 'ADDAADDA'),
  };
}
console.log(JSON.stringify({ ...common, results }, null, 2));
