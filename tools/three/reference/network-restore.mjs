// From the repository root after node tools/three/build.mjs:
// node tools/three/reference/network-restore.mjs [output-directory]
// CPU simulation only. No browser, window, GPU or user save directory.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initSync, Simulation } from '../../../target/tide3d-three/backend.js';
import { NetworkFlow, RoadNetwork } from '../../../packages/engine/network.js';
import { engineId, run } from '../../agent/host.mjs';
import { bundleGame } from '../native/game-bundle.mjs';

const out = process.argv[2] || 'target/r51/identity';
const wasm = await readFile('target/tide3d-three/backend_bg.wasm');
initSync({ module: wasm });
globalThis.__tideHost = { createSimulation: () => new Simulation() };

// This exact function also runs in QuickJS using the published kit entry point.
function simulate({ end, save, reverse }) {
  const road = RoadNetwork.grid(9, 9);
  const agents = Array.from({ length: 100 }, (_, i) => {
    const [a, b] = road.edges[(i * 47) % road.edges.length];
    const [from, to] = i % 2 ? [a, b] : [b, a];
    return {
      id: 'unit-' + i,
      from,
      to,
      speed: 8 + (i % 6),
      goal: (from + (i % 3 === 0 ? 20 : 8)) % road.nodes.length,
    };
  });
  if (reverse) agents.reverse();
  const empty = { minX: 1000, minZ: 1000, maxX: 1020, maxZ: 1050 };
  const flow = new NetworkFlow(road, { agents, view: empty }, save);
  try {
    if (save && flow.snapshot() !== save) throw Error('Restoring changed the checkpoint');
    const start = flow.stats.tick;
    for (let t = start; t < end; t++) flow.step(t >= 300 && t < 700 ? 76 : -1, empty);
    if (flow.stats.tick !== end || flow.stats.visible || flow.get('missing') !== undefined)
      throw Error('Unexpected tick, visible actor or unknown ID');

    // Read every pose while the draw list is empty, in canonical ID order.
    const poses = agents.map((_, i) => {
      const key = 'unit-' + i;
      const actor = flow.get(key);
      if (actor?.key !== key || actor.id !== (reverse ? agents.length - 1 - i : i))
        throw Error('Incorrect offscreen identity for ' + key);
      const { id, ...pose } = actor;
      return pose;
    });
    flow.observe();
    const visible = flow.agents;
    if (
      visible.length !== agents.length ||
      new Set(visible.map((a) => a.key)).size !== agents.length
    )
      throw Error('Missing or duplicate visible agents');
    for (const [slot, actor] of visible.entries()) {
      const key = flow.keyAt(slot);
      const pose = flow.get(key);
      if (key !== actor.key || pose?.id !== actor.id || pose.x !== actor.x || pose.z !== actor.z)
        throw Error('Visible slot mismatch at ' + slot);
    }
    return { start, stats: flow.stats, save: flow.snapshot(), poses };
  } finally {
    flow.dispose();
    road.dispose();
  }
}

async function nativeBundle() {
  const dir = await mkdtemp(join(tmpdir(), 'tide-network-'));
  try {
    const entry = join(dir, 'restart.js');
    await writeFile(
      entry,
      `import { NetworkFlow, RoadNetwork } from '@tide3d/engine/kits';
       ${simulate.toString()}
       globalThis.__tideReplayProbe = { profile: {}, ...simulate(globalThis.__tideConfig) };`,
    );
    return await bundleGame(entry);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function compare(actual, expected) {
  assert.ok(
    actual.save === expected.save,
    'Checkpoint bytes changed at tick ' + expected.stats.tick,
  );
  assert.deepEqual(actual.stats, expected.stats);
  assert.equal(actual.poses.length, expected.poses.length);
  let maxDelta = 0;
  for (const [i, pose] of expected.poses.entries()) {
    for (const [key, value] of Object.entries(pose)) {
      const observed = actual.poses[i][key];
      if (['x', 'z', 'yaw', 'speed', 'progress'].includes(key)) {
        // Only the reported pose goes through the native host's JSON number conversion.
        assert.ok(
          Number.isFinite(observed) && Math.abs(value - observed) < 1e-12,
          pose.key + '.' + key,
        );
        maxDelta = Math.max(maxDelta, Math.abs(value - observed));
      } else assert.equal(observed, value, pose.key + '.' + key);
    }
  }
  return maxDelta;
}

const { bundle, buildId } = await nativeBundle();
const first = simulate({ end: 420 });
assert.ok(first.stats.rerouted > 0, 'The closure must affect a route before saving');
const native = await run({
  bundle,
  host: 'macos',
  headless: true,
  reverse: true,
  save: first.save,
  end: 820,
});
const last = simulate({ save: native.save, end: 1200 });
const stages = [first, native, last];
assert.deepEqual(
  stages.map((stage) => stage.start),
  [0, 420, 820],
);
assert.ok(stages.every((stage) => stage.stats.violations === 0));
assert.ok(last.stats.delivered > native.stats.delivered);
const maxPoseDelta = compare(native, simulate({ end: 820 }));
assert.equal(compare(last, simulate({ end: 1200 })), 0);

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const result = {
  mode: 'Node/Wasm to headless QuickJS (reversed declarations) to Node/Wasm',
  engineId: engineId(),
  buildId,
  wasmSha256: sha256(wasm),
  units: first.poses.length,
  offscreen: first.poses.length,
  maxPoseDelta,
  checkpointBytesExact: true,
  checkpoints: stages.map(({ start, stats, save }) => ({
    start,
    stats,
    bytes: Buffer.byteLength(save),
    sha256: sha256(save),
  })),
};
await mkdir(out, { recursive: true });
await writeFile(join(out, 'restore.json'), JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify(result));
