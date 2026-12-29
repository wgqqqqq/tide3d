// Run after building the Web host. No renderer is attached in these tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { initSync, Simulation } from '../../../target/tide3d-three/backend.js';
import { Settlement } from '../../../packages/engine/settlement.js';

initSync({ module: await readFile('target/tide3d-three/backend_bg.wasm') });
globalThis.__tideHost = { createSimulation: () => new Simulation() };

for (const population of [100, 1000, 10000]) {
  test(
    'a ' + population + '-worker shift balances with and without a detour, even across restart',
    () => {
      const options = { population, stock: 14, seed: 7104 };
      const continuous = new Settlement(options),
        wait = new Settlement(options);
      let resumed;
      for (let n = 1; n <= 1380; n++) {
        if (n === 121) {
          continuous.closeFor(1080);
          wait.closeFor(1080);
        }
        if (n === 460) continuous.hire();
        const a = continuous.step(),
          b = wait.step();
        if (n === 484) {
          assert.equal(a.inTransit, 8);
          resumed = new Settlement(options, JSON.parse(JSON.stringify(continuous.snapshot())));
          assert.deepEqual(resumed.stats, a);
        } else if (resumed) assert.deepEqual(resumed.step(), a);
        for (const s of [a, b]) {
          assert.equal(s.blocked, n >= 121 && n <= 1200);
          assert.equal(s.gatherers + s.carriers + s.makers + s.idle, population);
          assert.equal(s.stock + s.consumed, 14 + s.delivered);
          assert.equal(s.reserve + s.delivered + s.inTransit, 16 + s.extracted);
          assert.equal(s.consumed, 2 * s.produced);
          assert.equal(s.credits + s.spent, 60 + 8 * s.produced);
          assert.equal(s.spent, (s.hired ? 20 : 0) + s.detours * 2);
        }
        if (n === 450) assert.ok(a.stalled && a.waiting > 0 && a.carriers === 0);
        if (n === 500) assert.ok(a.stalled && a.carriers > 0 && a.bypass && b.stalled);
        if (n === 545) assert.ok(!a.stalled && a.delivered === 8 && b.stalled);
        if (n === 1200) assert.ok(a.produced > b.produced && a.credits > b.credits && b.stalled);
        if (n === 1261) assert.ok(!b.stalled && b.delivered > 0);
      }
      assert.deepEqual(resumed.snapshot(), continuous.snapshot());
      for (const model of [resumed, continuous, wait]) model.dispose();
    },
  );
}

test('a pending closure and hire survive saving. Invalid restores leave the live state intact', () => {
  const model = new Settlement({ seed: 3 });
  model.closeFor(1);
  model.hire();
  const save = model.snapshot();
  const copy = new Settlement({ seed: 3 }, save);
  assert.deepEqual(copy.step(), model.step());
  assert.ok(copy.stats.hired && copy.stats.blocked);
  assert.ok(!copy.step().blocked);
  const before = copy.snapshot();
  const foreign = new Settlement({ seed: 2 });
  for (const invalid of [
    { ...save, data: '{}' },
    { ...save, hire: 3 },
    { ...save, data: '' },
    foreign.snapshot(),
  ]) {
    assert.throws(() => copy.restore(invalid));
    assert.deepEqual(copy.snapshot(), before);
  }
  const corrupt = JSON.parse(before.data);
  corrupt[3] = JSON.parse(save.data)[3];
  assert.throws(() => copy.restore({ ...before, data: JSON.stringify(corrupt) }), /clocks/);
  assert.deepEqual(copy.snapshot(), before);
  assert.throws(() => copy.closeFor(-1));
  copy.reset();
  assert.equal(copy.stats.tick, 0);
  copy.dispose();
  copy.dispose();
  assert.throws(() => copy.step(), /disposed/);
  model.dispose();
  foreign.dispose();
  assert.throws(() => new Settlement({ periode: 60 }), /Unknown/);
  assert.throws(() => new Settlement({ population: 0 }));
  assert.throws(() => new Settlement({ period: 0 }));
});

test('carrier staffing determines the actual order size', () => {
  for (const population of [1, 100]) {
    const model = new Settlement({ population, stock: 0, reserve: 24, batch: 9 });
    const s = model.step();
    assert.equal(s.inTransit, population === 1 ? 3 : 9);
    assert.ok(s.carriers > 0);
    model.dispose();
  }
});

test('one worker can fully staff or partially staff the same route under different crew policies', () => {
  for (const [crew, quantity] of [
    [1, 9],
    [6, 2],
  ]) {
    const sim = new Settlement({ population: 1, stock: 0, batch: 9, crew });
    assert.equal(sim.step().inTransit, quantity);
    assert.throws(() => sim.restore({ ...sim.snapshot(), version: 1 }), /snapshot/);
    sim.dispose();
  }
  assert.throws(() => new Settlement({ crew: 0 }));
});

test('the native settlement host rejects incomplete recipes and unknown commands', () => {
  for (const wrong of [0, [], true, '']) assert.throws(() => new Settlement(wrong), /options/);
  const sim = new Settlement();
  const config = JSON.parse(JSON.parse(sim.snapshot().data)[2]).recipe;
  sim.dispose();
  const host = new Simulation();
  const open = (p) => host.createSettlement(100, 1, JSON.stringify(p), '');
  assert.throws(() => open({ ...config, crew: undefined }));
  assert.throws(() => open({ ...config, rescue: true }));
  const handle = open(config);
  assert.equal(handle.observe()[0], 2);
  assert.throws(() => handle.step(-2, true));
  assert.equal(handle.observe()[1], 0);
  handle.free();
  host.free();
});
