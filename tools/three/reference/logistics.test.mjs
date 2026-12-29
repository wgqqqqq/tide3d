// Compare continuous Rust/Wasm execution with a cold restore. No canvas required.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { Scene } from '../../../target/tide3d-three/three.core.js';
import { initSync, Simulation } from '../../../target/tide3d-three/backend.js';
import { Logistics } from '../../../packages/engine/logistics.js';

initSync({ module: await readFile('target/tide3d-three/backend_bg.wasm') });
globalThis.__tideHost = { createSimulation: () => new Simulation() };
const plan = {
  travel: 210,
  seed: 7104,
  factories: [
    { id: 'yard', stock: 0, batch: 6, price: 16 },
    { id: 'mill', stock: 0, batch: 6, output: 2, price: 5 },
  ],
};

test('a priority changes what gets made, with one carrier and no duplicated payments', () => {
  for (const [id, goods, cash] of [
    ['yard', [9, 6], 224],
    ['mill', [3, 18], 188],
    [null, [6, 12], 206],
  ]) {
    const sim = new Logistics(plan);
    sim.closeFor(240);
    sim.prioritize(id);
    let resumed;
    for (let tick = 1; tick <= 1260; tick++) {
      const s = sim.step();
      assert.equal(s.tick, tick);
      assert.equal(s.blocked, tick <= 240);
      assert.equal(
        s.factories.reduce((q, p) => q + p.makers, 0),
        s.makers,
      );
      assert.equal(s.gatherers + s.carriers + s.idle + s.makers, 100);
      assert.equal(
        s.spent,
        s.factories.reduce((q, p) => q + 2 * p.orders, 0),
      );
      assert.equal(
        s.reserve + (s.shipment?.quantity ?? 0) + s.factories.reduce((q, p) => q + p.delivered, 0),
        12 + s.extracted,
      );
      if (tick === 241)
        assert.deepEqual(s.shipment, { id: id ?? 'yard', quantity: 6, elapsed: 0, duration: 210 });
      if (tick === 311) resumed = new Logistics(plan, JSON.parse(JSON.stringify(sim.snapshot())));
      else if (resumed) assert.deepEqual(resumed.step(), s);
    }
    assert.deepEqual(
      sim.stats.factories.map((p) => p.produced),
      goods,
    );
    assert.equal(sim.stats.credits, cash);
    assert.deepEqual(sim.snapshot(), resumed.snapshot());
    resumed.dispose();
    sim.dispose();
  }
});

test('pending priorities and closures survive restore, but cannot reroute accepted loads', () => {
  const line = new Logistics(plan);
  line.prioritize('mill');
  line.step();
  line.prioritize('yard');
  line.closeFor(220);
  const saved = line.snapshot();
  line.reset();
  assert.equal(line.stats.tick, 0);
  line.restore(saved);
  const after = line.step();
  assert.equal(after.priority, 'yard');
  assert.equal(after.shipment.id, 'mill');
  for (let i = 0; i < 209; i++) line.step();
  assert.equal(line.stats.factories[1].delivered, 6);
  assert.equal(line.stats.shipment, null);
  assert.equal(line.stats.spent, 2);
  while (line.stats.tick < 222) line.step();
  assert.equal(line.stats.shipment.id, 'yard');
  const before = line.snapshot();
  assert.throws(() => line.restore({ ...saved, priority: 2 }));
  assert.throws(() => line.restore({ ...saved, data: 'bad' }));
  assert.throws(() => line.prioritize('ghost'));
  assert.deepEqual(line.snapshot(), before);
  assert.throws(() => new Logistics({ ...plan, travel: 0 }));
  assert.throws(() => new Logistics({ factories: [{ id: 'a' }, { id: 'a' }] }));
  assert.throws(() => new Logistics({ ...plan, travel: 40 }, saved));
  line.dispose();
  line.dispose();
  assert.throws(() => line.step(), /disposed/);
});

test('level switching retires the worker pool and restores the in-flight order once', async () => {
  const hooks = registerHooks({
    resolve(name, context, next) {
      if (name !== '@tide3d/three') return next(name, context);
      const url = new URL('../../../target/tide3d-three/three.core.js', import.meta.url).href;
      return { url, shortCircuit: true };
    },
  });
  let Levels;
  try {
    ({ Levels } = await import('../../../packages/engine/levels.js'));
  } finally {
    hooks.deregister();
  }
  const updates = new Set();
  const levels = new Levels({
    scene: new Scene(),
    onTick(fn) {
      updates.add(fn);
      return () => updates.delete(fn);
    },
  });
  const step = () => updates.forEach((fn) => fn());
  let line;
  levels.add('industry', (level) => {
    line = level.logistics('shared', plan);
  });
  levels.add('elsewhere', () => {});
  levels.go('industry');
  line.prioritize('mill');
  step();
  const retired = line;
  const before = levels.gameplay().logistics.shared;
  assert.equal(before.shipment.id, 'mill');
  line.prioritize('yard');
  levels.go('elsewhere');
  assert.equal(updates.size, 0);
  assert.throws(() => retired.step(), /disposed/);
  levels.go('industry');
  assert.equal(updates.size, 1);
  assert.deepEqual(levels.gameplay().logistics.shared, before);
  for (let i = 0; i < 210; i++) step();
  assert.equal(line.stats.factories[1].delivered, 6);
  assert.equal(line.stats.shipment.id, 'yard');
  assert.equal(line.stats.spent, 4);
  levels.clear();
  assert.equal(updates.size, 0);
});
