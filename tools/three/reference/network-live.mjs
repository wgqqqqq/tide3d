// Build the Web SDK, then node tools/three/reference/network-live.mjs [out].
// No application windows. The macOS and Web hosts submit one frame per tick.
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { initSync, Simulation } from '../../../target/tide3d-three/backend.js';
import { NetworkFlow } from '../../../packages/engine/network.js';
import { engineId, run } from '../../agent/host.mjs';
import { hash } from '../../agent/archive.mjs';
import { pixels } from '../../agent/pixels.mjs';
import { launch } from '../../compare/browser.mjs';
import { difference, summary } from '../../compare/frame-metrics.mjs';
import { bundleGame } from '../native/game-bundle.mjs';
import { workload } from './network-workload.mjs';

const out = process.argv[2] || 'target/r54';
await mkdir(out, { recursive: true });
const wasm = await readFile('target/tide3d-three/backend_bg.wasm');
initSync({ module: wasm });
globalThis.__tideHost = { createSimulation: () => new Simulation() };
const { roads, agents, cuts, near } = workload();
assert.equal(roads.nodes.length, 1024);
assert.equal(cuts.length, 32);
assert.equal(agents.length, 1000);
const ticks = 360;
const restart = 180;
const { bundle, buildId } = await bundleGame('tools/three/reference/network-live-probe.js');
const report = {
  engineId: engineId(),
  buildId,
  wasmSha256: hash(wasm),
  workload: {
    nodes: roads.nodes.length,
    edges: roads.edges.length,
    agents: agents.length,
    near,
    draw: 'all',
    ticks,
    restart,
    closures: [[61, 120, 31], [121, 240, 32]],
  },
  measurement: {
    resolution: [640, 400],
    cadence: 'One 60 Hz step per frame, paced offscreen Metal or headless browser RAF',
    sample: 'Includes first frame, closure changes and checkpoint at tick 180. Queue completion includes CPU.',
    bytes: 'Per-frame arrays. Simulation windows are 64 bytes in both modes. Renderer transfer excludes simulation and GPU uploads.',
    submitted: 'Instanced box count before rasterization. No individual pixel visibility measurement.',
  },
  runs: {},
  differences: {},
};

// Ordinary packed single-view transport with full decisions supplies the
// independent reference for both two-window transports and for both restarts.
const reference = new NetworkFlow(roads, { agents });
const states = [];
let checkpoint, final;
try {
  for (let tick = 1; tick <= ticks; tick++) {
    const closed = tick <= 60 || tick > 240 ? -1 : tick <= 120 ? cuts.slice(1) : cuts;
    const { visible, violations, ...state } = reference.step(closed);
    assert.equal(visible, 1000);
    assert.equal(violations, 0);
    states.push(state);
    if (tick === restart) checkpoint = reference.snapshot();
  }
  final = reference.snapshot();
} finally {
  reference.dispose();
  roads.dispose();
}
assert.ok(states[119].rerouted > 0 && states[119].stranded === 0);
assert.ok(states[179].stranded > 0 && states[179].waiting > 0);
assert.equal(states.at(-1).stranded, 0);
report.checkpoint = hash(checkpoint);
report.final = hash(final);

const captures = new Map();
const saves = new Map();
let traffic, resumed;
async function render(host, mode, saved) {
  const bound = mode !== 'sync';
  const name = host + '-' + mode;
  const frames = ticks - (saved ? restart : 0);
  const result = await run({
    bundle, host, saved, frames, bound, paced: true, capture: true, headless: false,
  });
  const { profile: p, history, start, png } = result;
  assert.equal(p.backend, host === 'web' ? 'WebGPU' : 'Metal');
  assert.equal(start, ticks - frames);
  assert.equal(history.length, frames);
  assert.equal(p.starts.length, frames);
  assert.equal(p.draws.length, frames);
  assert.ok(p.draws.every((draws) => draws === 1));
  assert.equal(result.agentCount, 1000);
  assert.equal(hash(result.save), report.final);
  if (!saved) {
    assert.equal(hash(result.checkpoint), report.checkpoint);
    if (bound) saves.set(host, result.checkpoint);
  }
  for (const row of [p.firstFrame, p.lastFrame]) assert.equal(row.instances, 1000);
  for (const row of history) {
    assert.equal(row.submitted, 1000);
    assert.equal(row.triangles, 12000);
    assert.equal(row.boundBatches, bound ? 1 : 0);
    assert.equal(row.boundInstances, bound ? 1000 : 0);
    assert.equal(row.summaryBytes, 72);
    assert.equal(row.poseBytes, bound ? 0 : 64000);
    assert.ok(row.instanceBytes > 0 && row.transferBytes > 0);
  }
  assert.deepEqual(
    result.traffic.map(({ moving, cruising, ...state }) => state),
    states.slice(start),
  );
  traffic ??= result.traffic;
  // Only authoritative state is checkpointed. A resumed run computes fresh
  // 8-tick straight-line certificates. Compare that work across restarts
  // and keep the uninterrupted moving counts as a separate reference.
  if (saved) {
    resumed ??= result.traffic;
    assert.deepEqual(result.traffic, resumed);
    assert.deepEqual(result.traffic.map((s) => s.moving), traffic.slice(start).map((s) => s.moving));
  } else assert.deepEqual(result.traffic, traffic);
  const series = (key) => history.map((row) => row[key]);
  const total = (key) => series(key).reduce((a, b) => a + b, 0);
  report.runs[name] = {
    backend: p.backend,
    adapter: p.adapter,
    browser: p.browser,
    frames,
    start,
    path: p.lastFrame.path,
    drawsPerFrame: 1,
    submittedPerFrame: 1000,
    boundInstancesPerFrame: history[0].boundInstances,
    summaryBytesPerFrame: history[0].summaryBytes,
    poseBytesPerFrame: history[0].poseBytes,
    rendererTransferBytes: summary(series('transferBytes')),
    totalRendererTransferBytes: total('transferBytes'),
    totalGPUInstanceBytes: total('instanceBytes'),
    cpuMs: summary(p.cpuMs.samples),
    completionMs: summary(p.queueMs.samples),
    intervalMs: summary(p.starts.slice(1).map((t, i) => t - p.starts[i])),
    frameSha256: hash(png),
  };
  captures.set(name, png);
  await writeFile(join(out, 'network-live-' + name + '.png'), png);
  console.log(name, frames, report.runs[name].rendererTransferBytes, report.runs[name].completionMs);
}

for (const host of ['macos', 'web']) {
  await render(host, 'sync');
  await render(host, 'bind');
}
await render('macos', 'resume', saves.get('web'));
await render('web', 'resume', saves.get('macos'));
assert.ok(traffic.some((s) => s.cruising > 0 && s.cruising < 1000));
report.traffic = traffic.filter(({ tick }) => tick % 60 === 0);
report.trafficSha256 = hash(JSON.stringify(traffic));
report.recomputedCruisingFrames = resumed.filter((s, i) => s.cruising !== traffic[i + restart].cruising).length;
const browser = await launch();
try {
  const page = await browser.newPage();
  const decoded = new Map();
  for (const [name, image] of captures) decoded.set(name, await pixels(page, image));
  for (const host of ['macos', 'web']) {
    const reference = decoded.get(host + '-sync');
    for (const mode of ['bind', 'resume']) {
      const name = host + '-' + mode;
      const delta = difference(reference, decoded.get(name));
      assert.equal(delta.changed, 0, name);
      report.differences[name] = delta;
    }
  }
  report.differences.crossHost = difference(decoded.get('macos-bind'), decoded.get('web-bind'));
} finally {
  await browser.close();
}
await writeFile(join(out, 'network-live.json'), JSON.stringify(report, null, 2) + '\n');
console.log(report.differences);
