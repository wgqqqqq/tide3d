import assert from 'node:assert/strict';
import test from 'node:test';
import { registerHooks } from 'node:module';
import * as THREE from '../../target/tide3d-three/index.js';

const hooks = registerHooks({
  resolve(name, context, next) {
    if (name !== '@tide3d/three') return next(name, context);
    return {
      shortCircuit: true,
      url: new URL('../../target/tide3d-three/index.js', import.meta.url).href,
    };
  },
});
const { Actors, GameAssets } = await import('./gameplay.js');
hooks.deregister();

test('prefabs share resources, keep independent transforms and release explicitly', () => {
  const assets = new GameAssets();
  let built = 0;
  function template() {
    built++;
    return new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
  }
  const a = assets.spawn('crate', template),
    b = assets.spawn('crate', template);
  a.position.x = 1;
  assert.equal(b.position.x, 0);
  assert.equal(a.geometry, b.geometry);
  assert.equal(a.material, b.material);
  assert.equal(built, 1);
  assets.release('crate');
  assert.notEqual(assets.spawn('crate', template).geometry, a.geometry);
  assert.equal(built, 2);
});

test('concurrent lookups share one promise and failed loads can be retried', async () => {
  const assets = new GameAssets();
  const pending = assets.load('level', async () => {
    throw Error('missing level');
  });
  assert.equal(
    assets.load('level', () => null),
    pending,
  );
  await assert.rejects(pending, /missing level/);
  assert.equal(await assets.load('level', async () => 42), 42);
});

test('patrol, pause and nearest visible interaction follow scene parents', () => {
  const scene = new THREE.Scene();
  const steps = new Set(),
    calls = [];
  const actors = new Actors({
    scene,
    onTick(fn) {
      steps.add(fn);
      return () => steps.delete(fn);
    },
    worldPositions: (objects) => objects.map((o) => o.getWorldPosition(new THREE.Vector3())),
  });
  const hero = new THREE.Group(),
    npc = new THREE.Group(),
    parent = new THREE.Group(),
    shop = new THREE.Group();
  parent.position.x = 5;
  scene.add(parent, shop, hero);
  parent.add(npc);
  actors.add(shop, {
    radius: 2,
    onInteract() {
      calls.push('shop');
    },
  });
  const patrol = actors.add(npc, {
    path: [
      [1, 0, 0],
      [0, 0, 0],
    ],
    speed: 2,
    radius: 1,
    onInteract() {
      calls.push('npc');
    },
  });
  const tick = () => steps.forEach((fn) => fn({ delta: 0.25 }));
  tick();
  assert.equal(npc.position.x, 0.5);
  patrol.paused = true;
  tick();
  assert.equal(npc.position.x, 0.5);
  assert(actors.interact(hero));
  hero.position.x = 5.5;
  assert(actors.interact(hero));
  parent.visible = false;
  assert(!actors.interact(hero));
  assert.deepEqual(calls, ['shop', 'npc']);
  patrol.remove();
  parent.visible = true;
  assert(!actors.interact(hero));
});

test('bare and stationary actors reserve their objects without scheduling movement', () => {
  const scene = new THREE.Scene();
  const player = new THREE.Group();
  const station = new THREE.Group();
  scene.add(player, station);
  const actors = new Actors({
    scene,
    onTick: () => assert.fail('stationary actor subscribed to movement'),
    worldPositions(objects) {
      assert.deepEqual(objects, [player, station]);
      return objects.map((object) => object.getWorldPosition(new THREE.Vector3()));
    },
  });
  for (let i = 0; i < 32; i++) {
    const prop = new THREE.Group();
    scene.add(prop);
    actors.add(prop);
    assert.throws(() => actors.add(prop), /unique actor/);
  }
  assert.equal(actors.interact(player), false);
  actors.add(station, {
    path: [[1, 0, 0]],
    speed: 0,
    onInteract(_, actor) {
      actor.remove();
      actor.remove();
    },
  });
  assert.equal(actors.interact(player), true);
  assert.equal(actors.interact(player), false);
  actors.add(station).remove();
});
