// Verify Group A against the actual Wasm hosts before comparing rendered frames.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { bundleGame } from '../../native/game-bundle.mjs';
import { initSync, Simulation } from '../../../../target/tide3d-three/backend.js';

initSync({ module: await readFile('target/tide3d-three/backend_bg.wasm') });
const here = import.meta.dirname;
const first = {
  name: 'js-network',
  setup(api) {
    api.onResolve({ filter: /^@tide3d\/engine\/kits$/ }, () => ({
      path: join(here, 'network.mjs'),
    }));
  },
};
async function load(js) {
  const { bundle } = await bundleGame(join(here, 'fixture.js'), { plugins: js ? [first] : [] });
  Function(bundle.toString())();
  const make = globalThis.makeHarborFixture;
  delete globalThis.makeHarborFixture;
  return make;
}

const reference = await load(true);
const native = await load(false);
// Forbid even accidental use of a host in the pure JS reference.
function makeJs(saved) {
  const prior = globalThis.__tideHost;
  delete globalThis.__tideHost;
  try {
    return reference(saved);
  } finally {
    globalThis.__tideHost = prior;
  }
}
globalThis.__tideHost = { createSimulation: () => new Simulation() };
function mesh(n) {
  return {
    isInstancedMesh: true,
    count: n,
    instanceMatrix: {
      count: n,
      array: new Float32Array(n * 16),
      clearUpdateRanges() {},
      addUpdateRange() {},
    },
  };
}
function equalBytes(a, b, label) {
  if (a === b) return;
  let offset = 0;
  while (a[offset] === b[offset]) offset++;
  assert.fail(
    label +
      ' at ' +
      offset +
      ' ' +
      a.slice(Math.max(0, offset - 76), offset + 56) +
      ' != ' +
      b.slice(Math.max(0, offset - 76), offset + 56),
  );
}
function save(world) {
  return Object.fromEntries(['vehicles', 'walkers', 'cargo'].map((k) => [k, world[k].snapshot()]));
}
function close(world) {
  for (const item of Object.values(world)) item.dispose();
}
function ledger(text) {
  const { plan, stock, records } = JSON.parse(text);
  for (const r of records) if (r.sample) r.sample = r.sample.map(Number);
  return { plan: JSON.parse(plan), stock, records };
}
let a = makeJs(),
  b = native();
const bridges = [1, 5, 9, 13, 17];
for (const closed of [[], [9], bridges, [5, 9, 13, 17], [1, 13], [], [0, 20]]) {
  for (let from = 0; from < 25; from++)
    for (let to = 0; to < 25; to++)
      assert.deepEqual(a.roads.path(from, to, closed), b.roads.path(from, to, closed));
}
const summary = [
  'tick',
  'delivered',
  'moving',
  'waiting',
  'stranded',
  'rerouted',
  'occupants',
  'violations',
  'visible',
];
const matrices = { walkers: mesh(9520), vehicles: mesh(480) };
const checks = new Set([
  1, 39, 40, 119, 120, 170, 250, 499, 500, 720, 1000, 1001, 1440, 2040, 2700, 3100,
]);
const view = { minX: -60, minZ: -50, maxX: 56, maxZ: 25 };
let arrivals = 0,
  positions = 0,
  matricesSeen = 0;
const bind = () => {
  a.vehicles.bind(matrices.vehicles);
  a.walkers.bind(matrices.walkers);
};
bind();
for (let tick = 1; tick <= 3100; tick++) {
  const closed =
    tick < 40
      ? []
      : tick < 120
        ? [9]
        : tick < 170
          ? bridges
          : tick < 500
            ? [9, 22]
            : tick < 1500
              ? [22]
              : [];
  for (const kind of ['vehicles', 'walkers']) {
    const cuts = kind === 'vehicles' ? closed : -1;
    const draw = kind === 'vehicles' || tick % 400 < 5 ? null : view;
    const sa = a[kind].step(cuts, view, draw);
    const sb = b[kind].step(cuts, view, draw);
    for (const key of summary)
      if (sa[key] !== sb[key]) assert.equal(sa[key], sb[key], kind + ' ' + tick + ' ' + key);
    assert.equal(sa.violations, 0);
    if (!checks.has(tick)) continue;
    equalBytes(a[kind].snapshot(), b[kind].snapshot(), kind + ' tick ' + tick);
    positions += kind === 'vehicles' ? 480 : 9520;
    const drawB = mesh(matrices[kind].instanceMatrix.count);
    b[kind].sync(drawB);
    assert.equal(drawB.count, matrices[kind].count);
    for (let i = 0; i < drawB.count; i++) {
      assert.equal(a[kind].ids[i], b[kind].idAt(i));
      for (let j = i * 16; j < i * 16 + 16; j++)
        assert.ok(
          Math.abs(drawB.instanceMatrix.array[j] - matrices[kind].instanceMatrix.array[j]) < 1e-6,
        );
    }
    matricesSeen += drawB.count;
  }
  const received = a.cargo.observeNetwork(a.vehicles);
  assert.equal(received, b.cargo.observeNetwork(b.vehicles));
  arrivals += received;
  if (checks.has(tick)) {
    assert.deepEqual(ledger(a.cargo.snapshot()), ledger(b.cargo.snapshot()));
    assert.equal(a.cargo.observeNetwork(a.vehicles), 0);
    assert.equal(b.cargo.observeNetwork(b.vehicles), 0);
  }
  if (tick === 1000) {
    const savedA = save(a),
      savedB = save(b);
    close(a);
    close(b);
    a = makeJs(savedB);
    b = native(savedA);
    bind();
  }
}
assert.ok(arrivals > 350 && arrivals <= 480);
assert.ok(a.cargo.arrival('ORD-0001') > 1000);
assert.equal(a.cargo.stock('east-lighthouse'), 1);
assert.equal(a.cargo.arrival('ORD-0001'), b.cargo.arrival('ORD-0001'));
assert.equal(
  ledger(a.cargo.snapshot()).stock.reduce((x, y) => x + y, 0),
  arrivals,
);
console.log({
  ticks: a.vehicles.tick,
  arrivals,
  oil: a.cargo.arrival('ORD-0001'),
  positions,
  matricesSeen,
  peopleTrips: a.walkers.delivered,
});
close(a);
close(b);
