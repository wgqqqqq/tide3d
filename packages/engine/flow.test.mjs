import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { initSync, Simulation } from '../../target/tide3d-three/backend.js';
import {
  BoxGeometry,
  CatmullRomCurve3,
  InstancedMesh,
  MeshBasicMaterial,
  Object3D,
  Vector3,
} from '../../target/tide3d-three/index.js';
import { Flow } from './flow.js';
const hook = registerHooks({
  resolve(name, ctx, next) {
    if (name !== '@tide3d/three') return next(name, ctx);
    return {
      url: new URL('../../target/tide3d-three/index.js', import.meta.url).href,
      shortCircuit: true,
    };
  },
});
const { Route } = await import('./route.js');
hook.deregister();
initSync({
  module: await readFile(new URL('../../target/tide3d-three/backend_bg.wasm', import.meta.url)),
});
globalThis.__tideHost = { createSimulation: () => new Simulation() };
const route = new Route(
  new CatmullRomCurve3(
    [
      [0, 0, 0],
      [3, 2, -24],
      [30, 7, -32],
      [29, 6, 2],
    ].map((p) => new Vector3(...p)),
    true,
  ),
  { segments: 83, tangentStep: 0.47 },
);
const options = {
  length: route.length,
  agents: [
    { s: -3, side: -1, cruise: 7 },
    { s: 4, side: 1, cruise: 6 },
    { s: 35, side: -1, cruise: 9 },
  ],
};
const mesh = (n) => new InstancedMesh(new BoxGeometry(), new MeshBasicMaterial(), n);

test('the view can cross the seam and hide all poses without stopping the world', () => {
  const f = new Flow({ ...options, view: { start: -5, span: 9 } });
  assert.deepEqual(
    f.agents.map((a) => a.id),
    [0],
  );
  f.observe({ start: -5, span: 10 });
  assert.deepEqual(
    f.agents.map((a) => a.id),
    [0, 1],
  );
  const before = f.agents;
  for (let i = 0; i < 100; i++) assert.equal(f.step(false, { span: 0 }).visible, 0);
  assert.equal(f.stats.tick, 100);
  assert.equal(f.sync(mesh(1), route), 0);
  assert.equal(f.observe().visible, 3);
  assert.equal(f.stats.tick, 100);
  assert.equal(before[0].s, -3);
  assert.ok(f.agents[2].s > 35);
  f.dispose();
  f.dispose();
  assert.throws(() => f.step(), /disposed/);
});

test('one Rust matrix packet places multiple independently batched meshes on the same slope', () => {
  const f = new Flow(options);
  const a = mesh(3),
    b = mesh(3),
    object = new Object3D();
  for (let i = 0; i < 120; i++) {
    const count = f.step(false, i % 2 ? { start: -10, span: 30 } : undefined).visible;
    assert.equal(f.sync(a, route), count);
    f.sync(b, route);
    assert.deepEqual(a.instanceMatrix.array, b.instanceMatrix.array);
    for (const [j, agent] of f.agents.entries()) {
      route.pose(object, agent.s, agent.x);
      object.updateMatrix();
      for (const [k, v] of object.matrix.elements.entries())
        assert.ok(Math.abs(v - a.instanceMatrix.array[16 * j + k]) < 1e-5);
    }
  }
  f.dispose();
});

test('invalid public input does not advance the clock or write an undersized mesh', () => {
  const f = new Flow(options);
  assert.throws(() => f.step(true), /closure/);
  assert.throws(() => f.step(false, { span: -1 }), /view/);
  assert.throws(() => f.sync(mesh(2), route), /InstancedMesh/);
  assert.throws(
    () => new Flow({ ...options, agents: [...options.agents, options.agents[0]] }),
    /overlap/,
  );
  assert.equal(f.stats.tick, 0);
  f.dispose();
});
