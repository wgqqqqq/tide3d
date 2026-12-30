// Exercise the authored orders and projected robot footprints without a GPU.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';
import { initSync, Simulation } from '../../target/tide3d-three/backend.js';
import { Box3, Matrix4, Scene, Vector3 } from '../../target/tide3d-three/index.js';

const hook = registerHooks({
  resolve(name, context, next) {
    if (['./fleet.ts', './dispatch.ts', './dispatch'].includes(name))
      return {
        shortCircuit: true,
        url: new URL(name === './dispatch' ? './dispatch.ts' : name, import.meta.url).href,
        format: 'module-typescript',
      };
    const files = {
      '@tide3d/engine/kits': '../../packages/engine/kits.js',
      '@tide3d/three': '../../target/tide3d-three/index.js',
    };
    return next(files[name] ? new URL(files[name], import.meta.url).href : name, context);
  },
});
const { Shift } = await import('./dispatch.ts');
const { fleet } = await import('./fleet.ts');
hook.deregister();
initSync({
  module: readFileSync(new URL('../../target/tide3d-three/backend_bg.wasm', import.meta.url)),
});
globalThis.__tideHost = { createSimulation: () => new Simulation() };

// Use the rendered chassis and lamp vertices and the actual instance transforms.
// These paths are level, so a separating axis in XZ excludes a robot overlap.
function checkBodies(body, lights) {
  const bounds = new Box3();
  for (const { geometry } of [body, lights]) {
    geometry.computeBoundingBox();
    bounds.union(geometry.boundingBox);
  }
  const w = Math.max(-bounds.min.x, bounds.max.x);
  const d = Math.max(-bounds.min.z, bounds.max.z);
  const radiusSq = 4 * (w * w + d * d);
  const matrix = new Matrix4(),
    delta = new Vector3();
  const robots = Array.from({ length: body.count }, () => ({
    p: new Vector3(),
    x: new Vector3(),
    z: new Vector3(),
  }));
  const extent = (bot, axis) => w * Math.abs(bot.x.dot(axis)) + d * Math.abs(bot.z.dot(axis));
  return (tick) => {
    for (const [i, a] of robots.entries()) {
      body.getMatrixAt(i, matrix);
      a.p.setFromMatrixPosition(matrix);
      a.x.setFromMatrixColumn(matrix, 0);
      a.z.setFromMatrixColumn(matrix, 2);
      for (let j = 0; j < i; j++) {
        const b = robots[j];
        delta.subVectors(a.p, b.p);
        if (delta.lengthSq() > radiusSq) continue;
        const separate = [a.x, a.z, b.x, b.z].some(
          (axis) => Math.abs(delta.dot(axis)) > extent(a, axis) + extent(b, axis),
        );
        assert.ok(separate, 'robot footprints overlap at tick ' + tick + ' ids ' + i + ',' + j);
      }
    }
  };
}

for (const bulk of [false, true]) {
  test(
    (bulk ? '100' : '6') +
      ' carts deliver every order with open, temporary and continuous restrictions',
    (t) => {
      const scene = new Scene();
      const draw = fleet(scene);
      const [body, lights, loads] = scene.children;
      const completion = [];
      for (const closed of [() => false, (t) => t >= 2 && t < 210, () => true]) {
        const shift = new Shift(bulk);
        try {
          shift.state = 'moving';
          draw(shift);
          const check = checkBodies(body, lights);
          check(0);
          for (let t = 1; t <= 1000 && shift.state === 'moving'; t++) {
            shift.closed = closed(t);
            shift.step();
            draw(shift);
            const state = shift.trial();
            assert.equal(body.count, bulk ? 100 : 6);
            assert.equal(loads.count, state.onboard);
            assert.equal(state.delivered + state.onboard, state.picked);
            assert.ok(state.picked <= state.goal);
            assert.equal(state.violations, 0);
            check(t);
          }
          assert.equal(shift.state, 'complete');
          assert.equal(shift.delivered, bulk ? 16 : 4);
          assert.equal(shift.manifest.size, 0);
          completion.push(shift.flow.stats.tick);
        } finally {
          shift.flow.dispose();
        }
      }
      const [open, temporary, continuous] = completion;
      t.diagnostic(JSON.stringify({ open, temporary, continuous }));
      assert.ok(
        open < temporary && temporary < continuous,
        'expected faster delivery after reopening',
      );
    },
  );
}
