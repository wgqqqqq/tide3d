// Run after building target/tide3d-three. These are Node logic checks only.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { arch, cpus, platform, release } from 'node:os';
import { performance } from 'node:perf_hooks';
import { initSync, Simulation } from '../../../../target/tide3d-three/backend.js';
import { Kernel } from './js-kernel.js';

const out = new URL('../../../../target/mobility/', import.meta.url);
const binary = readFileSync(new URL('../tide3d-three/backend_bg.wasm', out));
initSync({ module: binary });
const host = new Simulation();

// Use exactly the same scalar inputs in both implementations. The 1000-agent
// check extends the loop, preserving the loading density of the 100-agent run.
function fixture(options, agents) {
  return {
    options: new Float64Array(options),
    agents: new Float64Array(agents),
    length: options[0],
    count: agents.length / 4,
  };
}
function warehouse(count) {
  const length = 69.10189581549106 * (count === 1000 ? 10 : 1);
  const small = [
    [9, 4],
    [9, 2.4],
    [5.65, 4.6],
    [5.65, 4.2],
    [2, 3.2],
    [35, 3.8],
  ];
  const agents = [];
  for (let i = 0; i < count; i++) {
    const [s, cruise] =
      count === 6
        ? small[i]
        : [9 - (Math.floor(i / 2) * length) / (count / 2), 2.6 + (i % 7) * 0.13];
    agents.push(s, i % 2 ? -1 : 1, cruise, 0);
  }
  return fixture([length, 1.1, count === 6 ? 2.85 : 1.25, 4, 0.72, 14, 22, 1], agents);
}

function match(actual, expected, tick) {
  assert.equal(actual.length, expected.length);
  for (let i = 0; i < expected.length; i++) {
    if (actual[i] !== expected[i])
      assert.fail(`Tick ${tick} field ${i}: Wasm ${actual[i]} vs JS ${expected[i]}`);
  }
}

// Verify arbitrary observations against the full frame as well as against JS.
// This catches shared errors in the filtering logic and tests that a read
// cannot change the clock or affect subsequent movement.
function compare(f, ticks, closeAt, reopenAt, checkOrder = false) {
  const { options, agents, count, length } = f;
  const wasm = host.createFlow(options, agents);
  const js = new Kernel(options, agents);
  let queries = 0,
    peakWaiting = 0,
    travel = Infinity;
  try {
    let all = wasm.observe(0, length);
    match(all, js.read(0, length), 0);
    let before,
      swaps = 0;
    const occupants = new Map();
    const closure = { closeAt, reopenAt, stopped: 0, waiting: 0, inside: 0, uncleared: 0 };
    for (let t = 1; t <= ticks; t++) {
      const previous = all;
      if (t === closeAt) {
        for (let i = 6; i < all.length; i += 6) {
          const lap = Math.floor(all[i] / length) * length;
          if (
            all[i + 1] * options[7] > 0 &&
            all[i] >= lap + options[5] &&
            all[i] < lap + options[6]
          )
            occupants.set(i, lap + options[6]);
        }
        closure.inside = occupants.size;
      }
      if (t === reopenAt) {
        before = all;
        closure.waiting = before[3];
        for (let i = 6; i < before.length; i += 6) if (before[i + 2] < 1e-6) closure.stopped++;
        for (const [i, exit] of occupants) if (before[i] < exit) closure.uncleared++;
      }
      const closed = t >= closeAt && t < reopenAt;
      js.step(closed);
      all = wasm.step(closed, 0, length);
      match(all, js.read(0, length), t);
      assert.equal(all.length, 5 + 6 * count);
      assert.equal(all[0], t);
      assert.equal(all[4], 0);
      // No full-lap passes in the five-agent grids. Independently count
      // changes of unwrapped order, including those across the finish line.
      if (checkOrder) {
        for (let i = 6; i < all.length; i += 6)
          for (let j = i + 6; j < all.length; j += 6)
            if ((previous[i] - previous[j]) * (all[i] - all[j]) < 0) swaps++;
        assert.equal(all[1], swaps);
      }
      peakWaiting = Math.max(peakWaiting, all[3]);
      if ((t - 1) % 47) continue;
      const start = -0.04 * length + ((t % 19) * length) / 20;
      const span = (t - 1) % 235 === 0 ? 0 : 0.1 * length;
      const selected = wasm.observe(start, span);
      match(selected, js.read(start, span), t);
      const expected = Array.from(all.subarray(0, 5));
      for (let k = 5; k < all.length; k += 6) {
        const delta = (all[k + 1] - start) % length;
        if ((delta < 0 ? delta + length : delta) < span)
          for (let j = k; j < k + 6; j++) expected.push(all[j]);
      }
      match(selected, expected, t);
      queries++;
    }
    for (let i = 6; i < all.length; i += 6) travel = Math.min(travel, all[i] - before[i]);
    assert.ok(travel > 10, 'A stopped agent did not recover');
    return {
      count,
      ticks,
      queries,
      closure,
      passes: all[1],
      changes: all[2],
      peakWaiting,
      minProgressAfterOpen: travel,
    };
  } finally {
    wasm.free();
  }
}

function* orders(speeds) {
  if (!speeds.length) yield [];
  for (const v of speeds)
    for (const rest of orders(speeds.filter((x) => x !== v))) yield [v, ...rest];
}
function grids() {
  const results = [];
  for (const row of orders([41.7, 44.6, 47.2, 50.8, 54.3])) {
    const f = fixture(
      [1410.3204271820375, 3.45, 5.75, 14, 0.7, 200, 284, 1],
      row.flatMap((v, i) => [-32 + 4.92 * (i + 1), i % 2 ? 1 : -1, v, 0]),
    );
    results.push(compare(f, 4500, 210, 510, true));
  }
  assert.equal(results.length, 120);
  assert.equal(results[0].passes, 0);
  assert.ok(results.at(-1).passes >= 10);
  return {
    orders: results.length,
    ticks: results.reduce((n, r) => n + r.ticks, 0),
    queries: results.reduce((n, r) => n + r.queries, 0),
    swaps: results.reduce((n, r) => n + r.passes, 0),
    original: results[0],
    reversed: results.at(-1),
  };
}

const warmup = 240,
  batches = 60,
  perBatch = 20;
function sample(f, mode, rust) {
  const { length, options, agents } = f;
  const flow = rust ? host.createFlow(options, agents) : new Kernel(options, agents);
  const readOnly = mode === 'readFull';
  const span = mode === 'stepHeader' ? 0 : mode === 'stepWindow' ? length / 10 : length;
  const start = -length / 25;
  const step = rust
    ? (closed) => flow.step(closed, start, span)
    : (closed) => {
        flow.step(closed);
        return flow.read(start, span);
      };
  const read = rust ? () => flow.observe(start, span) : () => flow.read(start, span);
  const times = [];
  let bytes = 0;
  try {
    for (let t = 0; t < warmup; t++) step(t % 480 < 210);
    const call = readOnly ? read : step;
    for (let b = 0; b < batches; b++) {
      const t0 = performance.now();
      for (let i = 0; i < perBatch; i++) {
        const tick = warmup + b * perBatch + i;
        bytes += call(tick % 480 < 210).byteLength;
      }
      times.push(((performance.now() - t0) * 1000) / perBatch);
    }
    times.sort((a, b) => a - b);
    const at = (q) => +times[Math.ceil(q * batches) - 1].toFixed(3);
    return { avgBytes: +(bytes / batches / perBatch).toFixed(2), p50Us: at(0.5), p95Us: at(0.95) };
  } finally {
    if (rust) flow.free();
  }
}
function timing(f) {
  const results = { count: f.count };
  for (const mode of ['stepHeader', 'stepWindow', 'stepFull', 'readFull']) {
    const js = sample(f, mode, false),
      wasm = sample(f, mode, true);
    assert.equal(js.avgBytes, wasm.avgBytes);
    results[mode] = { js, wasm };
  }
  return results;
}

const cases = [6, 100, 1000].map(warehouse);
const report = {
  environment: {
    node: process.version,
    v8: process.versions.v8,
    os: `${platform()} ${release()} ${arch()}`,
    cpu: cpus()[0].model,
    wasmBytes: binary.byteLength,
  },
  scope:
    'Node JS vs Rust via Web Wasm bindings. Logic and Float64Array output only. No SDK object conversion, transforms, graphics, display or input.',
  parity: {
    comparison:
      'Exact numeric equality of every field at tick 0 and after each step. Windows also checked against full packets.',
    grids: grids(),
    warehouse: cases.map((f) => compare(f, 570, 1, 211)),
    sustainedClosure: compare(cases[1], 2210, 501, 1851),
  },
  timing: {
    warmup,
    batches,
    perBatch,
    workload:
      'Warehouse fixtures at 60 Hz. Close for the first 210 of each 480 ticks. Each step includes output of stats only, a 10% window or all agents. readFull repeatedly observes tick 240 without advancing.',
    metric:
      'P50/P95 of batch means in microseconds per call. Bytes are mean returned packet size. Initialization and warmup excluded.',
    samples: cases.map(timing),
  },
};
host.free();
mkdirSync(out, { recursive: true });
writeFileSync(new URL('kernel.json', out), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report, null, 2));
