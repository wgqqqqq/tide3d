// Exercise the published callbacks against the actual Rust/Wasm simulation.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import * as THREE from '../../target/tide3d-three/index.js';
import { initSync, Simulation } from '../../target/tide3d-three/backend.js';

initSync({
  module: readFileSync(new URL('../../target/tide3d-three/backend_bg.wasm', import.meta.url)),
});
const loader = registerHooks({
  resolve(name, context, next) {
    if (name !== '@tide3d/three') return next(name, context);
    return {
      url: new URL('../../target/tide3d-three/index.js', import.meta.url).href,
      shortCircuit: true,
    };
  },
});
const { Game } = await import('./index.js');
loader.deregister();
globalThis.__tideAgent = true;
globalThis.__tideHost = { createSimulation: () => new Simulation() };

function setup() {
  const scene = new THREE.Scene();
  const game = new Game({ scene, camera: new THREE.PerspectiveCamera(), gravity: 0 });
  const box = (x = 0) => {
    const object = new THREE.Mesh(new THREE.BoxGeometry());
    object.position.x = x;
    scene.add(object);
    return object;
  };
  const hero = game.physics.attach(box(), { type: 'dynamic' });
  return { game, hero, box };
}

test('pressure plate opens a solid door and can be entered again', () => {
  const { game, hero, box } = setup();
  const door = game.physics.attach(box(3), { type: 'static' });
  const plate = box(2);
  let enters = 0;
  const exits = [];
  game.physics.attach(plate, {
    type: 'trigger',
    onEnter(actor) {
      assert.equal(actor, hero);
      assert.deepEqual(actor.worldPosition, [2, 0, 0]);
      if (!enters++) door.destroy();
    },
    onExit: (actor) => exits.push(actor),
  });
  game.start();
  hero.move(300, 0);
  game.step();
  assert.equal(hero.worldPosition[0], 2);
  game.step();
  assert.equal(enters, 1);
  assert.deepEqual(exits, []);
  hero.move(300, 0);
  game.step();
  assert.ok(hero.worldPosition[0] > 3);
  assert.deepEqual(exits, [hero]);
  hero.teleport(2, 0, 0);
  game.step();
  assert.equal(enters, 2);
  assert.equal(plate.visible, true);
  assert.deepEqual(
    game.events.map((e) => e.type),
    ['collision', 'triggerEnter', 'triggerExit', 'triggerEnter'],
  );
});

test('a pass-through emits both edges and a newly attached trigger cannot receive a stale exit', () => {
  const { game, hero, box } = setup();
  const zone = box(2);
  const events = [];
  const replacement = {
    type: 'trigger',
    onEnter: () => events.push('in'),
    onExit: () => events.push('out'),
  };
  const original = game.physics.attach(zone, {
    type: 'trigger',
    onEnter() {
      events.push('original');
      original.destroy();
      game.physics.attach(zone, replacement);
    },
    onExit: () => assert.fail('exit on a removed trigger'),
  });
  game.start();
  hero.move(300, 0);
  game.step();
  assert.deepEqual(events, ['original']);
  hero.move(-300, 0);
  game.step();
  assert.deepEqual(events, ['original', 'in', 'out']);
  assert.deepEqual(
    game.events.map((e) => e.tick),
    [1, 2, 2],
  );
  assert.deepEqual(game.diagnostics, []);
});

test('removing the actor inside a callback cancels later callbacks for that generation', () => {
  const { game, hero, box } = setup();
  const invalid = box(1);
  assert.throws(() => game.physics.attach(invalid, { type: 'trigger', onExit: 42 }), /onExit/);
  assert.throws(() => game.physics.attach(invalid, { type: 'static', onEnter() {} }), /onEnter/);
  const observed = [];
  game.physics.attach(box(), {
    type: 'trigger',
    onEnter(actor) {
      if (actor === hero) {
        hero.destroy();
        game.physics.attach(hero.object, { type: 'dynamic' });
      }
    },
  });
  game.physics.attach(box(), { type: 'trigger', onEnter: (actor) => observed.push(actor) });
  game.start();
  game.step();
  assert.deepEqual(observed, []);
  game.step();
  assert.equal(observed.length, 1);
  assert.notEqual(observed[0], hero);
  assert.equal(observed[0].object, hero.object);
});
