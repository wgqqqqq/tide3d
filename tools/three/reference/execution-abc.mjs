// A and D both play the game. D uses a retained Rust behavior graph for
// continuous properties. Only B consumes appearance changes and only C
// replays draw commands. Keep every recording outside the timed workload.
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { bundleGame } from '../native/game-bundle.mjs';
import { run, engineId } from '../../agent/host.mjs';
import { hash } from '../../agent/archive.mjs';
import { pipelineCosts } from '../../agent/frame-costs.mjs';
import { comparePresentation, fourWay } from './execution-parity.mjs';
import { scenes } from './execution-scenes.mjs';
import { summary } from '../../compare/frame-metrics.mjs';

const [out = 'target/r59/abc', host = 'macos', quality = 'bloom'] = process.argv.slice(2);
assert(['macos', 'web'].includes(host) && ['bloom', 'direct'].includes(quality));
await mkdir(out, { recursive: true });
const option = process.argv[5];
assert([undefined, '--camera', '--abcd', '--ad', '--poses'].includes(option));
const comparePoses = option === '--poses';
if (comparePoses) assert.equal(host, 'macos');
const cameraOnly = option === '--camera', release = option === '--ad' || comparePoses;
const withBehavior = option === '--abcd' || release;
const scene = process.argv[6] ?? 'orbit';
const workloadScene = scenes[scene];
assert(workloadScene && (withBehavior || scene === 'orbit'));
const entry = withBehavior ? workloadScene.entry : 'examples/orbit-foundry/main.ts';
const { bundle, buildId } = await bundleGame(entry, {
  before: ['tools/agent/seed.js', 'tools/agent/state-tape.js'],
  after: ['tools/agent/abc.js'],
});
const input = await readFile(workloadScene.input);
const direct = quality === 'direct';
const { frames, warmup, poses, channels, samples: sampleFrames } = workloadScene;
const cfg = {
  bundle,
  host,
  frames,
  ticks: frames,
  seed: 42,
  events: JSON.parse(input).events,
  headless: false,
  capture: true,
  maxInFlight: 3,
  frameTapeBuild: !release,
  frameCosts: true,
  direct,
};
const modes = { A: {}, C: { frameTape: true } };
const report = {
  scene, engineId: engineId(),
  buildId,
  input: hash(input),
  host,
  quality,
  frames,
  warmup,
  size: [640, 400],
  sampleFrames,
  runs: [],
};
const digest = (data) =>
  hash(
    JSON.stringify(data, (_, v) => {
      if (!v || Array.isArray(v) || typeof v !== 'object') return v;
      return Object.fromEntries(
        Object.keys(v)
          .sort()
          .map((k) => [k, v[k]]),
      );
    }),
  );
const average = (data) =>
  +(data.slice(warmup).reduce((a, b) => a + b, 0) / (frames - warmup)).toFixed(4);

// Repeat the instrumented A workload independently of normal A/B/C timings.
// Use a distinct output name so partial measurements cannot replace a group.
const stem = host + '-' + quality + (option ? option.slice(1) : '');
if (!cameraOnly) {
  const record = async (behavior) => {
    const { profile, diagnostics } = await run({
      ...cfg, behavior, stateTape: 'record', verifySteps: withBehavior,
    });
    assert.deepEqual(diagnostics, []);
    return profile;
  };
  const recording = await record(false);
  const { data, decodeMs: unused, snapshot, ...tape } = recording.stateTape;
  report.tape = { ...tape, bytes: Buffer.byteLength(data), sha256: hash(data) };
  if (!release) modes.B = { stateTape: data };
  if (withBehavior) {
    const native = await record(true);
    assert.equal(recording.behavior, undefined);
    assert.equal(native.behavior.updates, frames + 1); // initial pose plus one update per tick
    assert.equal(native.behavior.initialWrites, channels);
    assert(native.behavior.evaluated > 0 && native.behavior.writes > channels);
    assert(snapshot.length > 0);
    assert.equal(recording.states.length, frames);
    for (let i = 0; i < frames; ++i)
      assert.deepEqual(JSON.parse(native.states[i]), JSON.parse(recording.states[i]), 'State drift at tick ' + (i + 1));
    report.behavior = {
      ...native.behavior,
      states: digest(recording.states.map(s => JSON.parse(s))),
      presentation: comparePresentation(data, native.stateTape.data, snapshot, native.stateTape.snapshot),
    };
    assert.equal(report.behavior.presentation.frames, frames);
    modes.D = { behavior: true };
    if (comparePoses) modes.P = { behavior: true, publishPoses: true };
  }
  workloadScene.verify(recording.gameplay);
  report.gameplay = digest(recording.gameplay);
}

async function measure(mode, inspect) {
  const {
    profile: p,
    png,
    diagnostics,
    samples,
  } = await run({
    ...cfg,
    ...modes[mode],
    ...(inspect && { sampleFrames, details: 'ADP'.includes(mode) }),
  });
  assert.deepEqual(diagnostics, []);
  assert.equal(p.backend, host === 'macos' ? 'Metal' : 'WebGPU');
  assert.equal(p.draws.length, frames);
  // Rust counts actual draws and input triangles (before visibility) from
  // both camera and shader passes. Fail even on a drift between screenshots.
  const source = p.recording ?? p;
  assert(source.passes.length === frames && source.passes.every((x) => x === (direct ? 1 : 5)));
  assert.equal(source.triangles.length, frames);
  if (mode === 'C') {
    assert.deepEqual(p.passes, source.passes);
    assert.deepEqual(p.triangles, source.triangles);
  }
  if (cameraOnly) {
    assert.equal(source.gameplay.components.orbit.phase, 'won');
    report.gameplay = digest(source.gameplay);
  } else if (mode !== 'B') assert.equal(digest(source.gameplay), report.gameplay);
  const workload = {
    draws: digest(p.draws),
    triangles: digest(p.triangles),
    callsPerFrame: p.passes[0],
    finalPng: hash(png),
  };
  report.workload ??= workload;
  assert.deepEqual(workload, report.workload, mode + ' workload or final image drift');
  if (inspect) {
    const hashes = samples.map((x) => hash(x));
    assert(new Set(hashes).size > 5);
    report.samples ??= hashes;
    assert.deepEqual(hashes, report.samples, mode + ' sample drift');
    if ('ADP'.includes(mode)) {
      const output = mode === 'A' ? report :
        mode === 'P' ? (report.published = {}) : (report.behavior.render = {});
      if (mode !== 'A') {
        // Unlike the untimed state-tape check, this draw has no scripted
        // observer of every property. Report actual on-demand reads here.
        output.motion = p.behavior;
        const direct = mode === 'D';
        assert.equal(p.behavior.directPoses, direct ? poses : 0);
        assert.equal(p.behavior.writes, report.behavior.writes);
        assert.equal(p.behavior.evaluated, report.behavior.evaluated);
        assert.equal(p.behavior.directChanges + p.behavior.published, p.behavior.writes);
        if (direct) {
          assert(p.behavior.directChanges > 0 && p.behavior.published <= frames + 1);
          assert(p.behavior.poseReads <= poses + workloadScene.maxStepReads * frames,
            'unexpected eager pose reads');
        } else assert.equal(p.behavior.directChanges, 0);
      }
      output.adapter = p.adapter;
      output.browser = p.browser;
      output.passStats = p.passStats;
      output.queueSubmits = p.queueSubmits;
      // Count work from the first upload. Warm-up is excluded only from
      // the per-frame means. Missing counters stay absent on older drivers.
      assert.equal(p.byPass.length, frames);
      assert(p.byPass.every((passes) => passes.length === workload.callsPerFrame));
      output.passTotals = [];
      output.passMeans = p.byPass[0].map((first, i) => {
        const means = {};
        const totals = {};
        for (const key of Object.keys(first)) {
          const column = p.byPass.map((frame) => frame[i]?.[key]);
          if (!column.every(Number.isFinite)) continue;
          means[key] = average(column);
          if (!key.endsWith('Ms')) totals[key] = column.reduce((sum, n) => sum + n, 0);
        }
        output.passTotals.push(totals);
        return means;
      });
      if (withBehavior) {
        const direct = mode === 'D';
        const camera = output.passTotals[0];
        assert.equal(camera.poseResolved, direct ? frames * poses : 0);
        if (direct) {
          assert(camera.poseChanged > 0);
          if (host === 'web') assert(camera.poseMatrixBytes > 0);
          else assert.equal(camera.poseMatrixBytes, 0);
        }
        else assert.equal(camera.poseChanged, 0);
      }
      output.cameraMeans = {};
      for (const key of Object.keys(p.camera[0])) {
        const column = p.camera.map((x) => x[key]);
        if (column.every(Number.isFinite)) output.cameraMeans[key] = average(column);
      }
      if (cameraOnly) {
        assert.equal(p.camera.length, frames);
        const phases = output.cameraTimings = {};
        const record = (key, column) => {
          const ms = column.slice(warmup);
          phases[key] = { ...summary(ms), mean: average(column) };
        };
        for (const key of ['elapsedMs', 'matrixMs', 'batchMs', 'syncMs', 'submitMs'])
          record(key, p.byPass.map((frame) => frame[0][key]));
        // The following measurements subdivide batchMs.
        for (const key of ['collectMs', 'viewMs', 'classifyMs'])
          record(key, p.camera.map((row) => row[key]));
      }
      await writeFile(join(out, stem + (mode === 'A' ? '' : '-' + mode) + '.png'), png);
      console.log(host, quality, mode, output.cameraMeans);
    }
    return;
  }
  const cpu = p.cpuMs.samples;
  const pipeline = pipelineCosts(p);
  const row = {
    mode,
    firstMs: cpu[0],
    cpuMs: { mean: average(cpu), ...summary(cpu.slice(warmup)) },
    ...(mode !== 'C' && { stepOrApplyMs: average(p.stepMs), renderMs: average(p.renderMs) }),
    ...(mode === 'B' && { setupMs: p.stateTape.decodeMs }),
    ...(p.submitMs && { submitMs: average(p.submitMs) }),
    fps: pipeline.framesPerSecond,
    intervalMs: pipeline.startIntervalMs,
    throttleMs: pipeline.throttlePerFrameMs,
    drainMs: pipeline.drainMs,
  };
  report.runs.push(row);
  console.log(host, quality, mode, row.cpuMs, row.stepOrApplyMs, row.renderMs, row.fps);
}
if (cameraOnly) await measure('A', true);
else {
  const inspect = comparePoses ? 'PD' : release ? 'AD' : withBehavior ? 'ABCD' : 'ABC';
  const order = comparePoses ? 'PDDPPDDP' : release ? 'ADDAADDA' : withBehavior ? fourWay.join('') : direct ? 'ABC' : 'ABCBCACAB';
  for (const mode of inspect) await measure(mode, true);
  for (const mode of order) await measure(mode, false);
}
assert.equal(engineId(), report.engineId);
await writeFile(join(out, stem + '.json'), JSON.stringify(report, null, 2) + '\n');
