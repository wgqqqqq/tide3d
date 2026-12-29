// The same Wasm market used by the Web host, without a canvas or a renderer.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { Scene } from '../../../target/tide3d-three/three.core.js';
import { initSync, Simulation } from '../../../target/tide3d-three/backend.js';
import { Trade } from '../../../packages/engine/trade.js';

initSync({ module: await readFile('target/tide3d-three/backend_bg.wasm') });
globalThis.__tideHost = { createSimulation: () => new Simulation() };
const islands = [
  { id: 'port', stock: 24, produce: 4 },
  { id: 'yard', consume: 2 },
  { id: 'mill', consume: 2 },
];
const plan = { islands };
const sum = (rows, key) => rows.reduce((total, r) => total + r[key], 0);

test('three ships reserve distinct units, reprice after each booking, and settle across a cold restore', () => {
  for (const priority of ['yard', 'mill']) {
    const sim = new Trade(plan);
    sim.closeFor(120);
    sim.prioritize(priority);
    let resumed;
    for (let i = 1; i <= 780; i++) {
      const s = sim.step();
      if (resumed) assert.deepEqual(resumed.step(), s);
      assert.equal(s.tick, i);
      assert.equal(s.blocked, i <= 120);
      assert.equal(s.credits, 240 + s.profit);
      assert.equal(s.spent, sum(s.ships, 'spent'));
      assert.equal(s.earned, sum(s.ships, 'earned'));
      assert.equal(s.profit, sum(s.ships, 'profit'));
      assert.equal(sum(s.islands, 'cash') + s.credits + 2 * sum(s.islands, 'orders'), 30240);
      assert.equal(sum(s.islands, 'incoming'), sum(s.ships, 'quantity'));
      assert.equal(
        sum(s.islands, 'reserved'),
        s.ships.reduce((n, b) => n + b.quantity * b.price, 0),
      );
      assert.equal(
        sum(s.islands, 'stock') + sum(s.islands, 'consumed') + sum(s.ships, 'quantity'),
        24 + sum(s.islands, 'produced'),
      );
      if (i === 121) {
        assert.equal(s.credits, 206);
        assert.deepEqual(
          s.ships.map((b) => b.price),
          [12, 9, 12],
        );
        assert.equal(s.islands.find((m) => m.id === priority).incoming, 8);
        assert.equal(s.islands.find((m) => m.id === priority).decision, 'hold');
      }
      if (i === 210) {
        sim.prioritize(priority === 'yard' ? 'mill' : 'yard');
        resumed = new Trade(plan, JSON.parse(JSON.stringify(sim.snapshot())));
      }
      if (i === 301) {
        assert.equal(s.earned, 132);
        assert.equal(s.islands.find((m) => m.id === priority).delivered, 8);
        assert.ok(s.ships.every((b) => b.active && b.to === 'port' && !b.quantity));
      }
    }
    assert.deepEqual(
      sim.stats.islands.map((m) => m.delivered),
      [0, 12, 12],
    );
    assert.equal(sim.stats.credits, 432);
    assert.deepEqual(sim.snapshot(), resumed.snapshot());
    sim.dispose();
    resumed.dispose();
  }
});

test('invalid plans or failed restores do not replace a live fleet', () => {
  const market = new Trade(plan);
  market.step();
  const before = market.snapshot();
  assert.throws(() => market.prioritize('ghost'));
  assert.throws(() => market.closeFor(-1));
  assert.throws(() => market.restore({ ...before, data: 'bad' }));
  assert.throws(() => new Trade({ ...plan, ships: 1 }, before));
  assert.throws(() => new Trade({ ...plan, travel: 0 }));
  assert.throws(() => new Trade({ islands: [islands[0], islands[0]] }));
  assert.deepEqual(market.snapshot(), before);
  market.reset();
  assert.equal(market.stats.tick, 0);
  market.dispose();
  assert.throws(() => market.step(), /disposed/);
});

test('a level owns exactly one fleet clock and preserves its booked offers across re-entry', async () => {
  const hooks = registerHooks({
    resolve(name, context, next) {
      if (name !== '@tide3d/three') return next(name, context);
      return {
        shortCircuit: true,
        url: new URL('../../../target/tide3d-three/three.core.js', import.meta.url).href,
      };
    },
  });
  let Levels;
  try {
    ({ Levels } = await import('../../../packages/engine/levels.js'));
  } finally {
    hooks.deregister();
  }
  const ticks = new Set();
  const levels = new Levels({
    scene: new Scene(),
    onTick(fn) {
      ticks.add(fn);
      return () => ticks.delete(fn);
    },
  });
  const step = () => ticks.forEach((fn) => fn());
  let fleet;
  levels.add('world', (level) => {
    fleet = level.trade('channel', plan);
  });
  levels.add('away', () => {});
  levels.go('world');
  step();
  const saved = levels.gameplay().trade.channel;
  const retired = fleet;
  levels.go('away');
  assert.equal(ticks.size, 0);
  assert.throws(() => retired.step(), /disposed/);
  levels.go('world');
  assert.equal(ticks.size, 1);
  assert.deepEqual(fleet.stats, saved);
  for (let i = 0; i < 180; i++) step();
  assert.equal(fleet.stats.delivered, 12);
  assert.equal(fleet.stats.credits, 338);
  levels.clear();
  assert.equal(ticks.size, 0);
});
