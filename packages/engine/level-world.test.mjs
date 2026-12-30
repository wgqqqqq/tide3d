import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { Scene, PerspectiveCamera } from '../../target/tide3d-three/index.js';
import { initSync, Simulation } from '../../target/tide3d-three/backend.js';

const sdk = new URL('../../target/tide3d-three/', import.meta.url);
const hooks = registerHooks({
  resolve(name, context, next) {
    if (name !== '@tide3d/three') return next(name, context);
    return { url: new URL('index.js', sdk).href, shortCircuit: true };
  },
});
const { Game, levels } = await import('@tide3d/engine');
const { NetworkFlow, RoadNetwork, Delivery } = await import('@tide3d/engine/kits');
hooks.deregister();
initSync({ module: await readFile(new URL('backend_bg.wasm', sdk)) });
globalThis.__tideHost = { createSimulation: () => new Simulation() };

function create(storage) {
  return new Game({
    scene: new Scene(),
    camera: new PerspectiveCamera(),
    systems: [levels],
    storage,
  });
}

test('systems resume synchronously by name, reject corrupt rows and release only staged owners', () => {
  const game = create();
  const initial = { target: { id: 1 } };
  const retired = [];
  const factory = (key) => (saved) => {
    if (saved === 'broken') throw Error('Broken subsystem');
    return {
      value: saved ?? key,
      snapshot() {
        return this.value;
      },
      dispose() {
        retired.push(this.value);
      },
    };
  };
  let current,
    reverse = false;
  game.levels.add('lab', (level) => {
    const entries = [
      ['A', factory('a')],
      ['B', factory('b')],
    ];
    current = level.world('simulation', {
      version: 4,
      state: initial,
      systems: Object.fromEntries(reverse ? entries.reverse() : entries),
      validate: ({ state }) => state.target.id > 0,
    });
  });
  game.levels.go('lab');
  current.state.target.id = 2;
  assert.equal(initial.target.id, 1);
  current.systems.A.value = 'a2';
  const saved = game.save();
  const row = saved.levels.lab.simulation;
  assert.deepEqual(row, { version: 4, state: { target: { id: 2 } }, systems: { A: 'a2', B: 'b' } });
  current.systems.B.value = 'newer';
  current.state.target.id = 3;
  const previous = current;
  const fail = (patch) => {
    game.load({ ...saved, levels: { lab: { simulation: { ...row, ...patch } } } });
    assert.throws(() => game.levels.go('lab'));
    assert.equal(previous, current);
    assert.equal(current.state.target.id, 3);
    assert.equal(current.systems.B.value, 'newer');
  };
  fail({ version: 5 });
  fail({ state: {} });
  fail({ unknown: 3 });
  fail({ systems: { B: 'b' } });
  fail({ systems: { A: 'x', B: 'y', C: 'z' } });
  fail({ systems: { A: 'x', B: '' } });
  assert.deepEqual(retired, []);
  fail({ systems: { A: 'x', B: 'broken' } });
  fail({ state: { target: { id: 0 } } });
  assert.deepEqual(retired, ['x', 'b', 'a2']);
  reverse = true;
  game.load(saved);
  row.state.target.id = 77;
  game.levels.go('lab');
  assert.equal(current.state.target.id, 2);
  assert.equal(current.systems.A.value, 'a2');
  assert.equal(current.systems.B.value, 'b');
  assert.deepEqual(retired, ['x', 'b', 'a2', 'newer', 'a2']);
  game.dispose();
  assert.deepEqual(retired.slice(-2), ['a2', 'b']);
});

test('save failures keep the last stored world intact and never publish partial snapshots', () => {
  let text;
  const game = create({
    setItem: (_, value) => {
      text = value;
    },
    getItem: () => text,
  });
  let world;
  game.levels.add('lab', (level) => {
    world = level.world('test', {
      version: 1,
      state: { value: 7 },
      systems: { meter: () => ({ snapshot: () => 'valid', dispose() {} }) },
      validate: ({ state }) => state.value > 0,
    });
  });
  game.levels.go('lab');
  game.save();
  const valid = text;
  world.state.value = 0;
  assert.throws(() => game.save(), /validation/);
  world.state.value = Infinity;
  assert.throws(() => game.save(), /JSON/);
  world.state.value = 4;
  world.systems.meter.snapshot = () => Promise.reject(Error('delayed'));
  assert.throws(() => game.save(), /synchronous/);
  world.systems.meter.snapshot = () => 17;
  assert.throws(() => game.save(), /checkpoint/);
  assert.equal(text, valid);
  game.load();
  game.levels.go('lab');
  assert.equal(world.state.value, 7);
  game.dispose();
});

test('invalid world factories release constructed systems and leave the component ID reusable', () => {
  const game = create();
  let level;
  game.levels.add('lab', (active) => {
    level = active;
  });
  game.levels.go('lab');
  const base = { version: 1, state: {}, systems: {} };
  let releases = 0;
  const rejected = (options) => assert.throws(() => level.world('trial', { ...base, ...options }));
  rejected({ version: 0 });
  rejected({ systems: { ' ': () => {} } });
  rejected({ systems: { x: () => Promise.reject(Error('offline')) } });
  rejected({
    systems: {
      x: () => ({
        dispose() {
          releases++;
        },
      }),
    },
  });
  rejected({ validate: () => Promise.reject(Error('late')) });
  assert.equal(releases, 1);
  level.world('trial', base);
  assert.deepEqual(game.save().levels.lab.trial, base);
  assert(level.remove('trial'));
  assert.equal(game.save().levels, undefined);
  game.dispose();
});

test('a named line and ledger resume together before and after receipt without duplicating stock', () => {
  function make(save) {
    const game = create();
    if (save) game.load(JSON.parse(save));
    let current;
    game.levels.add('factory', (level) => {
      const road = level.own(
        new RoadNetwork({
          nodes: [0, 20, 40].map((x) => ({ x, z: 0 })),
          edges: [
            [0, 1],
            [1, 2],
          ],
        }),
      );
      const agents = [{ id: 'cart', from: 0, to: 1, goal: 2, speed: 8 }];
      const plan = {
        sites: [
          { id: 'rack', x: 0, z: 0, radius: 2, stock: 3 },
          { id: 'bench', x: 40, z: 0, radius: 2 },
        ],
        orders: [{ id: 'parts', from: 'rack', to: 'bench', carrier: 'cart', quantity: 2 }],
      };
      current = level.world('line', {
        version: 1,
        state: { closed: true, selected: 'cart' },
        systems: {
          motion: (saved) => new NetworkFlow(road, { agents }, saved),
          cargo: (saved) => new Delivery(plan, saved),
        },
        validate({ state, systems }) {
          assert(systems.motion.get(state.selected));
          systems.cargo.assertAt(systems.motion.stats.tick);
        },
      });
    });
    game.levels.go('factory');
    return { ...current, game };
  }
  function travel({ systems: { motion, cargo }, state }, end) {
    let receipts = 0;
    while (motion.stats.tick < end) {
      const { tick } = motion.step(state.closed ? 1 : -1);
      if (cargo.observe(tick, 'parts', 'cart', motion.get('cart'))) receipts++;
    }
    return receipts;
  }
  const start = make();
  assert.equal(travel(start, 320), 0);
  const pending = JSON.stringify(start.game.save());
  const mid = make(pending);
  assert.equal(mid.systems.motion.stats.tick, 320);
  assert.equal(mid.systems.cargo.stock('rack'), 1);
  assert.equal(mid.systems.cargo.stock('bench'), 0);
  assert.equal(JSON.stringify(mid.game.save()), pending);
  mid.state.closed = start.state.closed = false;
  assert.equal(travel(mid, 600), 1);
  const delivered = JSON.stringify(mid.game.save());
  const stale = JSON.parse(delivered);
  stale.levels.factory.line.systems.cargo = JSON.parse(pending).levels.factory.line.systems.cargo;
  assert.throws(() => make(JSON.stringify(stale)), /Missing delivery observation/);
  const end = make(delivered);
  assert.equal(end.systems.cargo.stock('bench'), 2);
  assert.equal(travel(end, 1100), 0);
  assert.equal(travel(start, 1100), 1);
  assert.deepEqual(start.game.save(), end.game.save());
  for (const item of [start, mid, end]) item.game.dispose();
});
