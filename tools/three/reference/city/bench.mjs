// From the repository root, build Web bindings with node tools/three/build.mjs.
// For --native also run cargo build --locked --release -p tide3d-js --bin tide-agent.
// node tools/three/reference/city/bench.mjs --native
// Add --unpacked to exercise the older f64 transport using the same binaries.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { cpus } from 'node:os';
import { join, resolve } from 'node:path';
import { initSync, Simulation } from '../../../../target/tide3d-three/backend.js';
import * as Three from '../../../../target/tide3d-three/three.core.js';
import * as sdk from '../../../../packages/engine/network.js';
import * as js from './network.js';
import { bundleGame } from '../../native/game-bundle.mjs';

// This function also runs unmodified in the headless QuickJS host.
// Use the same roads, spawns and 5 x 600 ticks as the Rust-only example.
// Here each call also returns every pose and updates three real instance buffers.
function measure(T, { NetworkFlow, RoadNetwork }, now, runs, transport) {
  // Check host capabilities once at creation. Nothing wraps advance or sync.
  if (transport) {
    const host = globalThis.__tideHost;
    const create = host.createSimulation.bind(host);
    host.createSimulation = () => {
      const sim = create();
      return {
        createNetwork(...args) {
          const world = sim.createNetwork(...args);
          if (!world.advance || !world.advancePacked)
            throw Error('Rebuild Wasm and tide-agent for the current network transport');
          if (transport === 'unpacked') world.advancePacked = undefined;
          return world;
        },
        free() {
          sim.free?.();
        },
      };
    };
  }
  const results = [];
  for (const [side, count, pitch] of [
    [9, 100, 20],
    [20, 1000, 32],
  ]) {
    const road = RoadNetwork.grid(side, side, pitch);
    const agents = Array.from({ length: count }, (_, id) => {
      const lane = (id * 47) % (2 * road.edges.length);
      const [a, b] = road.edges[lane >> 1];
      const [from, to] = lane % 2 ? [b, a] : [a, b];
      const goal = (from + (1 + (id % 3)) * side + 1 + (id % 5)) % road.nodes.length;
      return { from, to, goal, progress: pitch / 2, speed: 8 + (id % 6) };
    });
    const closed = road.edges.length >> 1;
    const mesh = () => new T.InstancedMesh(new T.BoxGeometry(), new T.MeshBasicMaterial(), count);
    const body = mesh(),
      roof = mesh(),
      lights = mesh();
    for (const batch of [1, 4]) {
      const samples = [];
      let expected;
      for (let run = 0; run <= runs; run++) {
        const flow = new NetworkFlow(road, { agents });
        const initialVersion = body.instanceMatrix.version;
        function update(edge) {
          flow.advance(batch, edge);
          flow.sync(body, roof, lights);
        }
        const changes = [];
        let ordinary = 0,
          check = 0;
        for (const edge of [-1, closed, -1, closed, -1]) {
          let start = now();
          update(edge);
          changes.push((now() - start) * 1000);
          start = now();
          for (let i = batch; i < 600; i += batch) update(edge);
          ordinary += (now() - start) * 1000;
          // Check outside timed sections, at identical ticks for both batches.
          const { tick, delivered, visible, violations, stranded } = flow.stats;
          if (visible !== count || violations || stranded || tick !== changes.length * 600)
            throw Error('Unexpected traffic counters ' + JSON.stringify(flow.stats));
          for (const m of [body, roof, lights]) {
            if (m.count !== count || m.instanceMatrix.version !== initialVersion + tick / batch)
              throw Error('Missed an instance matrix upload flag');
          }
          for (const n of [
            delivered,
            flow.stats.waiting,
            flow.stats.rerouted,
            flow.stats.occupants,
          ])
            check = Math.imul(check ^ n, 31);
          const a = body.instanceMatrix.array;
          const b = roof.instanceMatrix.array;
          const c = lights.instanceMatrix.array;
          for (let i = 0; i < a.length; i++) {
            if (!Number.isFinite(a[i]) || a[i] !== b[i] || a[i] !== c[i])
              throw Error('Mismatched instance matrices');
            check = Math.imul(check ^ Math.round(a[i] * 1000), 31);
          }
        }
        if (!flow.stats.delivered) throw Error('No deliveries');
        const result = { delivered: flow.stats.delivered, waiting: flow.stats.waiting, check };
        if (!run) expected = result;
        else if (JSON.stringify(result) !== JSON.stringify(expected))
          throw Error('Non-deterministic simulation');
        flow.dispose();
        if (run)
          samples.push({
            updateUs: ordinary / (3000 / batch - 5),
            closeUs: changes[1],
            reopenUs: changes[2],
            recloseUs: changes[3],
          });
      }
      const row = { count, batch, ...expected };
      for (const key of Object.keys(samples[0])) {
        const times = samples.map((x) => x[key]).sort((a, b) => a - b);
        row[key] = Number(times[runs >> 1].toFixed(2));
      }
      results.push(row);
    }
    for (const m of [body, roof, lights]) {
      m.dispose();
      m.geometry.dispose();
      m.material.dispose();
    }
  }
  return results;
}

// The replay performance.now() is a fixed simulation clock. Use the same
// monotonic Rust Instant timer as native game profiles, without a GPU or RAF.
async function native(runs, transport) {
  const dir = await mkdtemp(resolve('target/city-bench-'));
  try {
    const entry = join(dir, 'measure.js');
    await writeFile(
      entry,
      `
      import * as T from '@tide3d/three';
      import { NetworkFlow, RoadNetwork } from '@tide3d/engine/kits';
      globalThis.__tideReplayProbe = (${measure.toString()})(
        T, { NetworkFlow, RoadNetwork }, globalThis.__native.clock, ${runs}, ${JSON.stringify(transport)}
      );
    `,
    );
    const { bundle } = await bundleGame(entry);
    await writeFile(join(dir, 'bundle.js'), bundle);
    await writeFile(join(dir, 'request.json'), JSON.stringify({ headless: true }));
    execFileSync(process.env.TIDE_AGENT_BIN || resolve('target/release/tide-agent'), [dir]);
    return JSON.parse(await readFile(join(dir, 'result.json'), 'utf8'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const runs = 5;
const transport = process.argv.includes('--unpacked') ? 'unpacked' : 'packed';
initSync({ module: await readFile(resolve('target/tide3d-three/backend_bg.wasm')) });
globalThis.__tideHost = { createSimulation: () => new Simulation() };
const now = () => performance.now();
const groups = {
  'V8 JS': measure(Three, js, now, runs),
  'V8 Wasm': measure(Three, sdk, now, runs, transport),
};
if (process.argv.includes('--native')) groups['QuickJS Rust'] = await native(runs, transport);

const rows = [];
for (const [host, data] of Object.entries(groups)) {
  assert.equal(data.length, 4);
  for (const row of data) {
    const same = groups['V8 JS'].find((x) => x.count === row.count);
    for (const field of ['delivered', 'waiting', 'check'])
      assert.equal(row[field], same[field], [host, row.count, row.batch, field].join(' '));
    rows.push({ host, ...row });
  }
}
console.log(
  JSON.stringify(
    {
      platform: process.platform,
      cpu: cpus()[0]?.model,
      node: process.version,
      runs,
      warmups: 1,
      ticks: 3000,
      transport,
      check: 'Global counters and instance matrices rounded to 0.001 at 600-tick intervals',
      unit: 'Median microseconds per advance(batch) + sync(3 meshes), full view, no rendering',
      sampling:
        'updateUs averages ordinary calls per run; close, reopen and reclose each use the first such event in that run. Median across runs.',
      rows,
    },
    null,
    2,
  ),
);
