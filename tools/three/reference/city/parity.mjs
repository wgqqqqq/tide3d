// Compare the JS control against Rust/Wasm independently of the render loop.
// Run from the repository root after node tools/three/build.mjs.
import assert from 'node:assert/strict';
import { readFile, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { bundleGame } from '../../native/game-bundle.mjs';
import { initSync, Simulation, NetworkBatch } from '../../../../target/tide3d-three/backend.js';
import * as sdk from '../../../../packages/engine/network.js';
import * as js from './network.js';

initSync({
  module: await readFile(
    new URL('../../../../target/tide3d-three/backend_bg.wasm', import.meta.url),
  ),
});
globalThis.__tideHost = { createSimulation: () => new Simulation() };

// Report the render payload separately from the full-precision observations
// requested by this test. The game can render without ever reading .agents.
const renderStride = NetworkBatch.prototype.advancePacked ? 68 : 88;
const road = sdk.RoadNetwork.grid(9, 9);
const control = js.RoadNetwork.grid(9, 9);
assert.deepEqual(road.nodes, control.nodes);
assert.deepEqual(road.edges, control.edges);
const closed = road.edges.findIndex(([a, b]) => a === 40 && b === 41);
assert.ok(closed >= 0);
for (const edge of [-1, closed]) {
  for (const [from, to] of [
    [0, 80],
    [39, 42],
    [41, 40],
    [40, 40],
  ]) {
    assert.deepEqual(road.path(from, to, edge), control.path(from, to, edge));
  }
}
road.dispose();
control.dispose();
assert.deepEqual(js.RoadNetwork.grid(2, 1).path(0, 1, 0), []);
// Exactly representable half-metre spacing selects the independent weighted
// solver without changing any equal-cost ties. Compare every next hop.
for (const side of [9, 20]) {
  const grid = js.RoadNetwork.grid(side, side, 20);
  const weighted = js.RoadNetwork.grid(side, side, 20.5);
  for (const edge of [-1, grid.edges.length >> 1]) {
    assert.deepEqual(grid.plan(edge), weighted.plan(edge));
  }
}
const agents = road.edges.slice(0, 100).map((_, i) => {
  const [from, to] = road.edges[(i * 23) % road.edges.length];
  return {
    from,
    to,
    progress: 4 + (i % 13),
    speed: 7 + (i % 5),
    goal: (from + 2 + 9 * (i % 3)) % road.nodes.length,
  };
});
const native = new sdk.NetworkFlow(road, { agents });
const reference = new js.NetworkFlow(control, { agents });
const batches = [new sdk.NetworkFlow(road, { agents }), new js.NetworkFlow(control, { agents })];
const mesh = () => ({
  isInstancedMesh: true,
  instanceMatrix: { count: agents.length, array: new Float32Array(agents.length * 16) },
});
const a = mesh(),
  b = mesh();
let maxPoseError = 0,
  maxMatrixError = 0,
  peakWaiting = 0,
  windowSamples = 0,
  windowAgents = 0;
let occupantsOnClose, clearedAt;
const closeAt = 120,
  reopenAt = 960,
  ticks = 3600;
const view = { minX: -63, maxX: 63, minZ: -63, maxZ: 63 };
const fields = Object.keys(reference.agents[0]);

// Optional offscreen desktop host. Return every tick's counters plus every
// thirtieth window, then draw the final snapshot to exercise a real mesh.
async function quickJS() {
  const dir = await mkdtemp(resolve('target/city-parity-'));
  try {
    const entry = join(dir, 'scenario.js');
    await writeFile(
      entry,
      `
      import { NetworkFlow, RoadNetwork } from '@tide3d/engine/kits';
      import * as T from '@tide3d/three';
      const {agents,closed,closeAt,reopenAt,ticks,view}=${JSON.stringify({ agents, closed, closeAt, reopenAt, ticks, view })};
      const flow=new NetworkFlow(RoadNetwork.grid(9,9),{agents});
      const batch = new NetworkFlow(RoadNetwork.grid(9,9), {agents});
      const renderer=new T.WebGLRenderer(), scene=new T.Scene();
      const camera=new T.PerspectiveCamera(60,1.6,1,400);
      camera.position.set(0,140,60);
      camera.lookAt(0,0,0);
      const cars=new T.InstancedMesh(new T.BoxGeometry(1,1,3),new T.MeshBasicMaterial(),agents.length);
      scene.add(cars);
      const report=globalThis.__tideReplayProbe={stats:[],samples:[]};
      let previous=0;
      for(let t=1;t<=ticks;t++){
        const edge=t>=closeAt && t<reopenAt ? closed : -1;
        report.stats.push(flow.step(edge));
        if(t%30===0 || t===closeAt-1 || t===reopenAt-1) {
          batch.advance(t-previous,edge,view);
          previous=t;
        }
        if(t%30===0){
          flow.observe(view);
          if (JSON.stringify(flow.agents)!==JSON.stringify(batch.agents) ||
              JSON.stringify(flow.stats)!==JSON.stringify(batch.stats))
            throw Error('QuickJS batch diverged at '+t);
          flow.sync(cars);
          report.samples.push(flow.agents);
        }
      }
      flow.dispose();
      batch.dispose();
      renderer.setAnimationLoop(()=>renderer.render(scene,camera));
    `,
    );
    const { bundle } = await bundleGame(entry);
    await writeFile(join(dir, 'network.js'), bundle);
    await writeFile(join(dir, 'manifest.json'), JSON.stringify({ cases: [{ name: 'network' }] }));
    execFileSync(process.env.TIDE_JS_BIN || resolve('target/release/tide-js'), [dir]);
    const host = { darwin: 'macos', win32: 'windows' }[process.platform] ?? process.platform;
    const result = JSON.parse(await readFile(join(dir, 'results', host, 'network.json'), 'utf8'));
    assert.equal(result.probe.stats.length, ticks);
    assert.equal(result.probe.samples.length, ticks / 30);
    return { backend: result.backend, ...result.probe };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
const desktop = process.argv.includes('--native') ? await quickJS() : undefined;

function compare(t, sample) {
  assert.deepEqual(native.stats, reference.stats);
  for (const candidates of sample ? [reference.agents, sample] : [reference.agents]) {
    assert.equal(native.agents.length, candidates.length);
    for (const [i, p] of native.agents.entries()) {
      const q = candidates[i];
      for (const field of fields) {
        const delta = Math.abs(p[field] - q[field]);
        if (!(delta < 1e-8)) assert.fail(JSON.stringify({ t, i, field, p, q }));
        maxPoseError = Math.max(maxPoseError, delta);
      }
    }
  }
}
try {
  compare(0);
  let previous = 0;
  for (let t = 1; t <= ticks; t++) {
    const edge = t >= closeAt && t < reopenAt ? closed : -1;
    native.step(edge);
    reference.step(edge);
    compare(t);
    if (desktop) assert.deepEqual(native.stats, desktop.stats[t - 1]);
    const { occupants, waiting } = native.stats;
    peakWaiting = Math.max(peakWaiting, waiting);
    if (t === closeAt) occupantsOnClose = occupants;
    if (edge >= 0 && occupants === 0) clearedAt ??= t;
    if (t % 30 === 0 || t === closeAt - 1 || t === reopenAt - 1) {
      for (const batch of batches) batch.advance(t - previous, edge, view);
      previous = t;
    }
    if (t % 30 === 0) {
      const expected = native.agents.filter(
        ({ x, z }) => x >= view.minX && x <= view.maxX && z >= view.minZ && z <= view.maxZ,
      );
      native.observe(view);
      reference.observe(view);
      assert.deepEqual(native.agents, expected);
      compare(t, desktop?.samples[windowSamples]);
      for (const batch of batches) {
        assert.deepEqual(batch.stats, native.stats);
        compare(t, batch.agents);
      }
      assert.equal(native.sync(a), reference.sync(b));
      windowSamples++;
      windowAgents += a.count;
      for (let i = 0; i < 16 * a.count; i++) {
        maxMatrixError = Math.max(
          maxMatrixError,
          Math.abs(a.instanceMatrix.array[i] - b.instanceMatrix.array[i]),
        );
      }
    }
  }
  native.observe();
  reference.observe();
  compare(ticks);
  assert.equal(native.stats.violations, 0);
  assert.ok(native.stats.rerouted > 0 && occupantsOnClose > 0 && clearedAt < reopenAt);
  assert.ok(maxMatrixError < 1e-6 && peakWaiting > 0);
  assert.ok(windowAgents > 0 && windowAgents < agents.length * windowSamples);
  const completed = native.agents.filter((a) => a.trips > 0).length;
  assert.equal(completed, agents.length);
  console.log(
    JSON.stringify(
      {
        quickJS: desktop?.backend ?? null,
        agents: agents.length,
        ticks,
        closed,
        closeAt,
        reopenAt,
        occupantsOnClose,
        clearedAt,
        completed,
        peakWaiting,
        maxPoseError,
        maxMatrixError,
        stats: native.stats,
        windowSamples,
        windowAgents,
        renderStride,
        windowBytes: 56 * windowSamples + renderStride * windowAgents,
        fullBytes: (56 + renderStride * agents.length) * windowSamples,
        extraWindowBytesForInspection:
          renderStride === 68 ? 56 * windowSamples + 88 * windowAgents : 0,
      },
      null,
      2,
    ),
  );
} finally {
  native.dispose();
  reference.dispose();
  for (const batch of batches) batch.dispose();
}
