import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { initSync, Simulation } from '../../target/tide3d-three/backend.js';
import { Delivery } from './delivery.js';
import { NetworkFlow, RoadNetwork } from './network.js';

initSync({
  module: await readFile(new URL('../../target/tide3d-three/backend_bg.wasm', import.meta.url)),
});
globalThis.__tideHost = { createSimulation: () => new Simulation() };

const plan = {
  sites: [
    { id: 'rack', x: 0, z: 0, radius: 2, stock: 3 },
    { id: 'bench', x: 60, z: 0, radius: 2 },
  ],
  orders: [{ id: 'parts', from: 'rack', to: 'bench', carrier: 'cart', quantity: 2 }],
};

test('the first junction grant, scheduled ETA and return leg cannot credit a workbench', () => {
  const road = new RoadNetwork({
    nodes: [0, 20, 40, 60].map((x) => ({ x, z: 0 })),
    edges: [[0, 1], [1, 2], [2, 3]],
  });
  const flow = new NetworkFlow(road, { agents: [{ from: 0, to: 1, goal: 3, speed: 12 }] });
  let ledger = new Delivery(plan);
  let credited = 0;
  for (let tick = 1; tick <= 1000; tick++) {
    const stats = flow.step(tick <= 462 ? 1 : -1);
    const observe = () => ledger.observe(tick, 'parts', 'cart', flow.agents[0]);
    if (observe()) credited++;
    assert.equal(observe(), false);
    if (tick === 231 || tick === 462 || tick === 663) {
      assert.equal(ledger.stock('bench'), 0);
      assert.equal(ledger.arrival('parts'), undefined);
    }
    if (tick === 663) assert.equal(stats.delivered, 1);
    if (tick === 462 || tick === 780) {
      const saved = ledger.snapshot();
      ledger.dispose();
      ledger = new Delivery({ ...plan, sites: [...plan.sites].reverse() }, saved);
    }
  }
  assert.equal(flow.stats.delivered, 2);
  assert.equal(credited, 1);
  assert(ledger.arrival('parts') > 663 && ledger.arrival('parts') < 780);
  assert.equal(ledger.stock('rack'), 1);
  assert.equal(ledger.stock('bench'), 2);
  ledger.dispose();
  flow.dispose();
  road.dispose();
});

test('invalid observations and rejected restores preserve live state', () => {
  const ledger = new Delivery(plan);
  const position = { x: 58, z: 0 };
  const saved = ledger.snapshot();
  assert.throws(() => ledger.observe(1, 'parts', 'other', position));
  assert.throws(() => ledger.observe(1, 'parts', 'cart', { ...position, x: NaN }));
  assert.throws(() => ledger.observe(1.5, 'parts', 'cart', position));
  for (const value of [undefined, '', null, '{}']) assert.throws(() => ledger.restore(value));
  assert.equal(ledger.snapshot(), saved);
  assert(ledger.observe(1, 'parts', 'cart', position));
  assert.equal(ledger.arrival('parts'), 1);
  ledger.restore(saved);
  assert.equal(ledger.stock('bench'), 0);
  ledger.dispose();
  ledger.dispose();
  assert.throws(() => ledger.restore(saved), /disposed/);
});
