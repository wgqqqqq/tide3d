// Compare the two authored motion functions on separate real yards. No renderer,
// game loop or playback data is needed to read the 23 public properties.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { BehaviorGraph, initSync, Simulation } from '../../../target/tide3d-three/backend.js';
import { Scene, PerspectiveCamera } from '../../../target/tide3d-three/index.js';

const sdk = new URL('../../../target/tide3d-three/', import.meta.url);
const hooks = registerHooks({
  resolve(name, context, next) {
    if (name === '@tide3d/three') return { shortCircuit: true, url: new URL('index.js', sdk).href };
    if (name === '@tide3d/engine')
      return {
        shortCircuit: true,
        url: new URL('../../../packages/engine/index.js', import.meta.url).href,
      };
    const result = next(name, context);
    if (result.url.endsWith('.ts')) return { ...result, format: 'module-typescript' };
    return result;
  },
});
const { Game, levels } = await import('@tide3d/engine');
const { buildYard } = await import('../../../examples/orbit-foundry/art.ts');
const { scriptMotion } = await import('../../../examples/orbit-foundry/motion.ts');
const { graphMotion } = await import('../../../examples/orbit-foundry/graph-motion.ts');
hooks.deregister();
initSync({ module: await readFile(new URL('backend_bg.wasm', sdk)) });
globalThis.__tideHost = { createSimulation: () => new Simulation() };

function create(t, makeMotion) {
  const scene = new Scene();
  const game = new Game({ scene, camera: new PerspectiveCamera(), systems: [levels] });
  t.after(() => game.dispose());
  let yard, update;
  game.levels.add('orbit', (level) => {
    yard = buildYard(scene, level, [
      [-6, 0],
      [0, -5],
      [6, 0],
    ]);
    update = makeMotion(level, yard);
  });
  game.levels.go('orbit');
  assert.equal(game.renderer, undefined);
  return { game, yard, update };
}

function sample({ tug, gyro, core, mines, sentries, beacon }) {
  return [
    ...tug.position.toArray(),
    tug.rotation.y,
    gyro.rotation.y,
    ...core.scale.toArray(),
    beacon.intensity,
    ...mines.flatMap(({ ore }) => [ore.position.y, ore.rotation.y]),
    ...sentries.flatMap(({ body }) => [...body.position.toArray(), body.rotation.y]),
  ];
}

test('Orbit Foundry Rust motion matches script on every field, including rewind and idle input', (t) => {
  const rust = t.mock.method(BehaviorGraph.prototype, 'update');
  const a = create(t, scriptMotion),
    d = create(t, graphMotion);
  const ages = [...Array.from({ length: 1812 }, (_, i) => i), 0, 0, 161, 250, 251, 251];
  let maxError = 0,
    state;
  for (const age of ages) {
    state = Object.freeze({
      age,
      x: (age % 50) - 4,
      z: 10 - (age % 20),
      yaw: (age * Math.PI) / 64,
      delivered: Object.freeze([0, 1, 2].slice(0, age % 4)),
      fault: Math.floor(age / 180) % 2,
    });
    a.update(state);
    d.update(state);
    const left = sample(a.yard),
      right = sample(d.yard);
    assert.equal(left.length, 23);
    assert.equal(right.length, 23);
    for (let i = 0; i < left.length; i++) {
      const error = Math.abs(left[i] - right[i]);
      assert(error <= 1e-12, 'Motion drift at age ' + age + ', field ' + i);
      maxError = Math.max(maxError, error);
    }
  }
  assert.equal(rust.mock.callCount(), ages.length);
  assert.equal(rust.mock.calls[0].result[2], 23);
  assert.deepEqual([...rust.mock.calls.at(-1).result], [2, 0, 0, 0]);
  t.diagnostic(ages.length * 23 + ' comparisons, max absolute error ' + maxError);
  d.game.dispose();
  assert.throws(() => d.update(state), /disposed/);
});
