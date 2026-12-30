// The only injected part is GLB decoding. The clock and physics run the actual SDK and Rust/Wasm.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import * as T from '../../target/tide3d-three/index.js';
import { initSync, Simulation } from '../../target/tide3d-three/backend.js';

initSync({
  module: readFileSync(new URL('../../target/tide3d-three/backend_bg.wasm', import.meta.url)),
});
const loader = registerHooks({
  resolve(name, context, next) {
    if (name !== '@tide3d/three') return next(name, context);
    return {
      shortCircuit: true,
      url: new URL('../../target/tide3d-three/index.js', import.meta.url).href,
    };
  },
});
const { AnimationPlayer, Game, physics: physicsSystem, models: modelsSystem } = await import('./index.js');
loader.deregister();
globalThis.__tideAgent = true;

const box = () => new T.Mesh(new T.BoxGeometry());
const clip = (name, path) =>
  new T.AnimationClip(name, 1, [new T.NumberKeyframeTrack(path, [0, 1], [0, 60])]);
const move = clip('move', '.position[x]');
const turn = clip('turn', '.rotation[y]');
const dynamic = { type: 'dynamic', size: [1, 1, 1] };

function setup() {
  const game = new Game({ systems: [physicsSystem, modelsSystem], scene: new T.Scene(), camera: new T.PerspectiveCamera(), gravity: 0 });
  const root = new T.Group();
  const arm = box();
  arm.name = 'arm';
  root.add(arm);
  game.scene.add(root);
  const clips = [move, turn, clip('wave', 'arm.position[y]')];
  globalThis.__tideHost = {
    createSimulation: () => new Simulation(),
    parseGLB: () => ({ scene: root, animations: clips }),
  };
  return {
    game,
    root,
    arm,
    clips,
    load: () => game.models.load(Uint8Array.of(0x67, 0x6c, 0x54, 0x46, 0, 0, 0, 0, 0, 0, 0, 0)),
  };
}

test('sensor settlement precedes sampling, then IK and observations see the current pose', async () => {
  const { game, root, arm, load } = setup();
  const body = game.physics.attach(root, dynamic);
  const sensor = box();
  game.scene.add(sensor);
  const calls = [];
  game.physics.attach(sensor, {
    type: 'sensor',
    onEnter: () => calls.push(['sensor', game.physics.tick, arm.position.y]),
  });
  // Register first, before creating the automatic mixer.
  game.afterPhysics(() => calls.push(['after', game.physics.tick, arm.position.y]));
  game.onTick(() => {
    calls.push(['before', game.physics.tick, arm.position.y]);
    body.move(30, 0);
  });
  const model = await load();
  model.animator(
    { wave: { clip: 'wave', markers: { ready: 0.01 } } },
    {
      onMarker: () => calls.push(['animation', body.worldPosition[0], arm.position.y]),
    },
  );
  game.start();
  assert.deepEqual(calls, []);
  game.step();
  assert.deepEqual(calls, [
    ['before', 0, 0],
    ['sensor', 1, 0],
    ['animation', 0.5, 1],
    ['after', 1, 1],
  ]);
  assert.equal(game.diagnostics.length, 0);
  model.dispose();
  game.step();
  assert.equal(arm.position.y, 0);
});

test('position ownership is bidirectional and changing a failed plan leaves playback intact', () => {
  const { game, root, arm, clips } = setup();
  const player = new AnimationPlayer(root, clips);
  const moving = game.physics.attach(root, dynamic);
  player.play('wave').update(0.25);
  assert.throws(() => player.play('move'), { code: 'TIDE_POSITION_OWNER' });
  assert.throws(() => player.animator({ ok: 'turn', conflict: 'move' }), {
    code: 'TIDE_POSITION_OWNER',
  });
  player.update(0.25);
  assert.equal(arm.position.y, 30);
  assert.throws(() => game.physics.attach(arm, dynamic), { code: 'TIDE_POSITION_OWNER' });
  assert.equal(game.physics.size, 1);
  player.play('turn', { fade: 0.25 }).update(0.1);
  assert.throws(() => game.physics.attach(arm, dynamic), { code: 'TIDE_POSITION_OWNER' });
  player.update(0.15);
  const child = game.physics.attach(arm, dynamic);
  assert.equal(game.physics.size, 2);
  moving.destroy();
  player.play('move', { fade: 0 }).update(0.25);
  assert.equal(root.position.x, 15);
  player.dispose();
  game.physics.attach(root, dynamic);
  assert.equal(game.physics.get(arm), child);
});

test('an animated parent cannot drag a physics-owned child or emit an ownership diagnostic', async () => {
  const { game, arm, load } = setup();
  const body = game.physics.attach(arm, dynamic);
  const model = await load();
  model.play('move');
  game.afterPhysics(() => {
    assert.equal(arm.position.x, -game.tick);
    assert.equal(arm.getWorldPosition(new T.Vector3()).x, 0);
    assert.equal(body.worldPosition[0], 0);
  });
  game.start();
  game.step();
  game.step();
  assert.equal(game.diagnostics.length, 0);
  model.dispose();
});

test('new clocks wait for the next tick and a retired clock cannot run from an old snapshot', async () => {
  const { game, arm, load } = setup();
  const model = await load();
  const observed = [];
  game.onTick(({ tick }) => {
    if (tick === 1) model.play('wave');
    if (tick === 3) model.dispose();
  });
  game.afterPhysics(() => observed.push(arm.position.y));
  game.start();
  for (let step = 0; step < 4; step++) game.step();
  assert.deepEqual(observed, [0, 1, 0, 0]);
  assert.equal(game.diagnostics.length, 0);
});

test('a throwing pose restoration cannot make a retired clock or mixer write to a new owner', async () => {
  const { game, root, load } = setup();
  const model = await load();
  const animator = model.animator({ moving: 'move' });
  game.start();
  game.step();
  assert.equal(root.position.x, 1);
  let current = root.position.x;
  Object.defineProperty(root.position, 'x', {
    configurable: true,
    get: () => current,
    set(value) {
      if (value === 0) throw Error('Pose restoration failed');
      current = value;
    },
  });
  assert.throws(() => model.stop(), AggregateError);
  assert.equal(animator.set('moving'), false);
  const body = game.physics.attach(root, dynamic);
  model.play('turn');
  game.step();
  assert.equal(root.position.x, 1);
  assert.equal(body.worldPosition[0], 1);
  assert.equal(root.rotation.y, 1);
  model.dispose();
  assert.equal(root.position.x, 1);
  assert.equal(game.diagnostics.length, 0);
});
