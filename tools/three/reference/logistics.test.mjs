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
  sites: [
    { id: 'yard', stock: 0, batch: 6, price: 16 },
    { id: 'mill', rank: 1, stock: 0, batch: 6, output: 2, price: 5 },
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
        s.sites.reduce((q, p) => q + p.makers, 0),
        s.makers,
      );
      assert.equal(s.gatherers + s.carriers + s.idle + s.makers, 100);
      assert.equal(
        s.spent,
        s.sites.reduce((q, p) => q + 2 * p.orders, 0),
      );
      assert.equal(
        s.reserve + (s.shipment?.quantity ?? 0) + s.sites.reduce((q, p) => q + p.delivered, 0),
        12 + s.extracted,
      );
      if (tick === 241)
        assert.deepEqual(s.shipment, { id: id ?? 'yard', quantity: 6, elapsed: 0, duration: 210 });
      if (tick === 311) resumed = new Logistics(plan, JSON.parse(JSON.stringify(sim.snapshot())));
      else if (resumed) assert.deepEqual(resumed.step(), s);
    }
    assert.deepEqual(
      sim.stats.sites.map((p) => p.produced),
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
  assert.equal(line.stats.sites[1].delivered, 6);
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
  assert.throws(() => new Logistics({ sites: [{ id: 'a' }, { id: 'a' }] }));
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
  let Levels, addLogistics;
  try {
    ({ addLogistics } = await import('../../../packages/engine/components.js'));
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
    line = addLogistics(level, 'shared', plan);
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
  assert.equal(line.stats.sites[1].delivered, 6);
  assert.equal(line.stats.shipment.id, 'yard');
  assert.equal(line.stats.spent, 4);
  levels.clear();
  assert.equal(updates.size, 0);
});

test('shared production sites choose an explicit depot size, rank and priority budget', () => {
  const sites = [
    { id: 'air', stock: 0, rank: 1, batch: 3 },
    { id: 'recycle', stock: 0, batch: 3 },
    { id: 'power', stock: 0, batch: 3 },
  ];
  const options = { sites, capacity: 4, burst: 0, travel: 30 };
  assert.throws(() => new Logistics({ ...options, factories: sites }), /Unknown logistics option/);
  assert.throws(() => new Logistics({ ...options, capacity: 2 }), /capacity/);
  assert.throws(() => new Logistics({ ...options, burst: -1 }), /burst/);
  const sim = new Logistics(options);
  const reversed = new Logistics({ ...options, sites: [...sites].reverse() });
  for (const model of [sim, reversed]) model.prioritize('air');
  for (let i = 0; i < 180; i++) {
    const a = sim.step(),
      b = reversed.step();
    assert.deepEqual(a.shipment, b.shipment);
    assert.deepEqual(a.sites, [...b.sites].reverse());
    if (i === 0) {
      assert.equal(a.shipment.id, 'power');
      assert.equal(a.reserve, 1);
    }
  }
  assert.throws(() => sim.restore({ ...sim.snapshot(), version: 1 }), /shipping save/);
  sim.dispose();
  reversed.dispose();
});

test('the native plan rejects stale and partially upgraded logistics records', () => {
  const line = new Logistics(plan);
  const config = JSON.parse(line.snapshot().data)[1].plan;
  line.dispose();
  const host = new Simulation();
  const open = (p) => host.createLogistics(100, 7104, JSON.stringify(p), '');
  assert.throws(() => open({ ...config, factories: [] }));
  assert.throws(() => open({ ...config, burst: undefined }));
  assert.throws(() => open({ ...config, sites: [{ ...config.sites[0], rank: 1_000_001 }] }));
  const handle = open(config);
  assert.equal(handle.observe()[0], 2);
  assert.throws(() => handle.step(-2, -2));
  assert.throws(() => handle.step(-1, 2));
  assert.equal(handle.observe()[1], 0);
  handle.free();
  host.free();
});
