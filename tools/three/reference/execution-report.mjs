// Summarize --abcd, --ad and the native --poses control. Validate comparability
// before aggregating. The reported rate includes the first frame and GPU queue drain.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { behaviorPayload, fourWay } from './execution-parity.mjs';

const [directory, quality = 'bloom', baseline] = process.argv.slice(2);
const results = {};
let common;
for (const host of ['macos', 'web']) {
  const read = async (suffix, root = directory) => JSON.parse(await readFile(
    join(root, host + '-' + quality + '-' + suffix + '.json'), 'utf8',
  ));
  const diag = await read('abcd'), release = await read('ad');
  const poses = host === 'macos' ? await read('poses') : null;
  const prior = baseline && await read('ad', baseline);
  const observation = poses && (diag.scene ?? 'orbit') === 'orbit' && quality === 'bloom'
    ? JSON.parse(await readFile(join(directory, 'pose-reads.json'), 'utf8'))
    : null;
  const { engineId, buildId, input, frames, warmup, size, sampleFrames } = diag;
  const { draws, triangles, callsPerFrame } = diag.workload;
  const shared = {
    scene: diag.scene, engineId, buildId, input, quality, frames, warmup, size, sampleFrames, draws, triangles,
    callsPerFrame, states: diag.behavior.states,
  };
  common ??= shared;
  assert.deepEqual(shared, common);
  assert.equal(diag.host, host);
  assert.equal(diag.quality, quality);
  assert.equal(diag.samples.length, sampleFrames.length);
  assert.equal(diag.behavior.presentation.frames, frames);
  assert.equal(diag.behavior.updates, frames + 1);
  // Source counters describe different execution paths by design. Require
  // every other pass counter (including matrix and GPU traffic) to match.
  // On Web, direct pose batches transfer pose IDs instead of packed matrices.
  const traffic = rows => rows.map(({ poseResolved, poseChanged, poseMatrixBytes, ...row }) => {
    if (host === 'web') delete row.transferBytes;
    return row;
  });
  for (const sample of [diag, release]) {
    assert.equal(sample.behavior.render.adapter, sample.adapter);
    assert.equal(sample.passTotals.length, callsPerFrame);
    assert.deepEqual(traffic(sample.behavior.render.passTotals), traffic(sample.passTotals), host + ' pass traffic drift');
    assert.deepEqual(sample.behavior.render.motion, diag.behavior.render.motion);
  }
  for (const k of ['scene', 'engineId', 'buildId', 'input', 'host', 'quality', 'frames', 'warmup', 'size',
    'adapter', 'browser', 'sampleFrames', 'samples', 'gameplay', 'workload'])
    assert.deepEqual(diag[k], release[k], host + ' mismatch in ' + k);
  if (observation) {
    // The extra observer has its own bundle. Require the same engine,
    // inputs, final image and read count as the ordinary diagnostic run.
    for (const k of ['engineId', 'input', 'frames']) assert.equal(observation[k], diag[k]);
    assert.equal(observation.finalPng, diag.workload.finalPng);
    const live = diag.behavior.render.motion;
    assert.equal(observation.poseReads, live.poseReads);
    assert.equal(observation.directPoses, live.directPoses);
    assert.deepEqual(observation.byPhase.render, { calls: frames, reads: 0 });
  }
  if (poses) {
    for (const k of ['scene', 'engineId', 'buildId', 'input', 'host', 'quality', 'frames', 'warmup', 'size',
      'sampleFrames', 'samples', 'gameplay', 'workload'])
      assert.deepEqual(poses[k], release[k], 'Pose control mismatch in ' + k);
    assert.equal(poses.published.adapter, release.adapter);
    assert.equal(poses.behavior.render.adapter, release.adapter);
    assert.deepEqual(poses.published.passTotals, release.passTotals);
    assert.deepEqual(poses.behavior.render.passTotals, release.behavior.render.passTotals);
    assert.deepEqual(poses.behavior.render.motion, release.behavior.render.motion);
    assert.equal(poses.published.motion.published, poses.behavior.writes);
  }
  for (const k of ['updates', 'evaluated', 'writes', 'states', 'presentation', 'directChanges', 'published'])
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
  if (prior) {
    // The executable hashes may change. Require the same hardware,
    // workload, inputs, simulation and reference images before comparing.
    for (const k of ['input', 'host', 'quality', 'frames', 'warmup', 'size', 'adapter', 'browser',
      'sampleFrames', 'samples', 'gameplay', 'workload'])
      assert.deepEqual(prior[k], release[k], host + ' baseline mismatch in ' + k);
    assert.equal(prior.behavior.states, behavior.states);
    assert.equal(prior.behavior.writes, behavior.writes);
  }
  const payload = behaviorPayload(render.motion);
  // Matrix publication is a separate path from the graph result and JS
  // pose snapshots. Count all views, including an offscreen first consumer.
  const matrixBytes = render.passTotals.reduce((n, p) => n + (p.poseMatrixBytes ?? 0), 0);

  results[host] = {
    adapter: diag.adapter, browser: diag.browser, behavior, live: render.motion,
    payload,
    poseTransfers: { matrixBytes, totalBytes: payload.totalBytes + matrixBytes },
    ...(prior && {
      baseline: {
        engineId: prior.engineId, buildId: prior.buildId, release: summarize(prior, 'ADDAADDA'),
        camera: prior.behavior.render.passTotals[0],
      },
    }),
    ...(observation && { reads: observation.byPhase }),
    ...(poses && {
      published: poses.published.motion, publishedPayload: behaviorPayload(poses.published.motion),
      poseControl: summarize(poses, 'PDDPPDDP'),
    }),
    camera: { A: diag.passTotals[0], D: render.passTotals[0] },
    diagnostic: summarize(diag, fourWay.join('')),
    release: summarize(release, 'ADDAADDA'),
  };
}
console.log(JSON.stringify({ ...common, results }, null, 2));
