import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import * as T from '../../target/tide3d-three/index.js';
import { initSync, Simulation } from '../../target/tide3d-three/backend.js';

const sdk = new URL('../../target/tide3d-three/', import.meta.url);
initSync({ module: readFileSync(new URL('backend_bg.wasm', sdk)) });
const hook = registerHooks({
  resolve(name, context, next) {
    if (name === '@tide3d/engine/kits')
      return { url: new URL('../../packages/engine/kits.js', import.meta.url).href, shortCircuit: true };
    return name === '@tide3d/three'
      ? { url: new URL('index.js', sdk).href, shortCircuit: true }
      : next(name, context);
  },
});
const { Game, levels: levelsSystem, physics: physicsSystem } = await import('../../packages/engine/index.js');
const { relayBattery } = await import('./relay.ts');
hook.deregister();
globalThis.__tideAgent = true;
globalThis.__tideHost = { createSimulation: () => new Simulation() };

const pad = [0, 0], other = [2, 0];

function start(t, checkpoint) {
  const game = new Game({ systems: [levelsSystem, physicsSystem], scene: new T.Scene(), camera: new T.PerspectiveCamera() });
  if (checkpoint) game.load(JSON.parse(checkpoint));
  let station, level;
  game.levels.add('camp', (current) => {
    level = current;
    const model = new T.Mesh(new T.BoxGeometry(1, 1, 1));
    model.position.y = 0.5;
    station = relayBattery(level, model);
  }).go('camp');
  game.start();
  t.after(() => game.stop());
  function ghosts() {
    const colors = [];
    level.root.traverse((node) => {
      if (node.isMesh && node.material.transparent) {
        const { r, g } = node.material.color;
        colors.push(g > r ? 'green' : 'red');
      }
    });
    return colors;
  }
  return { station, level, ghosts, save: () => JSON.stringify(game.save()) };
}

test('reserve after preview, reload, cancel once and build', (t) => {
  const first = start(t);
  const a = first.station;
  assert.ok(a.preview(pad).ok);
  assert.deepEqual(first.ghosts(), ['green']);
  assert.equal(a.available, 1);
  assert.equal(a.reserve(), true);
  assert.deepEqual(first.ghosts(), []);
  assert.equal(a.reserve(), false);
  assert.equal(a.build(pad), undefined);
  assert.equal(a.relays.length, 0);

  const snapshot = JSON.parse(first.save()).levels.camp;
  assert.equal(snapshot['build:tower'].inventory, null);
  assert.deepEqual(snapshot['rpg:pack'].inventory.amounts, {});
  const { station: b, ghosts } = start(t, first.save());
  assert.equal(b.repair, 'reserved');
  assert.equal(b.available, 0);
  assert.equal(b.preview(pad).reason, 'resources');
  assert.deepEqual(ghosts(), ['red']);
  assert.equal(b.cancel(), true);
  assert.deepEqual(ghosts(), []);
  assert.equal(b.cancel(), false);
  assert.equal(b.finish(), false);
  assert.equal(b.available, 1);
  assert.ok(b.preview(pad).ok);
  assert.ok(b.build(pad));
  assert.deepEqual(ghosts(), []);
  assert.equal(b.available, 0);
  assert.equal(b.relays.length, 1);
  assert.equal(b.reserve(), false);
});

test('build first, reload, refund only the current building and then reserve', (t) => {
  const first = start(t);
  const id = first.station.build(pad);
  assert.ok(id);
  assert.equal(first.station.reserve(), false);
  const snapshot = JSON.parse(first.save()).levels.camp;
  assert.equal(snapshot['build:tower'].inventory, null);
  assert.deepEqual(snapshot['rpg:pack'].inventory.amounts, {});
  const { station: b, ghosts } = start(t, first.save());
  assert.equal(b.preview(pad).reason, 'occupied');
  assert.equal(b.preview(other).reason, 'resources');
  assert.equal(b.build(other), undefined);
  assert.equal(b.available, 0);
  assert.equal(b.dismantle(id), true);
  assert.deepEqual(ghosts(), []);
  assert.equal(b.dismantle(id), false);
  assert.equal(b.available, 1);
  const next = b.build(pad);
  assert.ok(next);
  assert.equal(b.dismantle(id), false);
  assert.equal(b.available, 0);
  assert.equal(b.dismantle(next), true);
  assert.equal(b.reserve(), true);
  assert.equal(b.available, 0);
});

test('finishing a saved reservation permanently consumes the battery', (t) => {
  const first = start(t);
  assert.ok(first.station.reserve());
  const second = start(t, first.save());
  assert.ok(second.station.finish());
  const { station } = start(t, second.save());
  assert.equal(station.repair, 'complete');
  assert.equal(station.finish(), false);
  assert.equal(station.cancel(), false);
  assert.equal(station.reserve(), false);
  assert.equal(station.build(pad), undefined);
  assert.equal(station.available, 0);
});

test('a mount error leaves the battery available for repair', (t) => {
  const { station, level } = start(t);
  level.register('tower/1', new T.Group());
  assert.ok(station.preview(pad).ok);
  assert.throws(() => station.build(pad), /Duplicate/);
  assert.equal(station.relays.length, 0);
  assert.equal(station.available, 1);
  assert.ok(station.reserve());
});
