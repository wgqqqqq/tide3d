// Independent measurements of the five AI cars. No player, renderer or wall clock.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { initSync, Simulation } from '../../../../target/tide3d-three/backend.js';
import { Box3, Vector3 } from '../../../../target/tide3d-three/index.js';
import { Flow } from '../../../../packages/engine/flow.js';

const file = (path) => new URL('../../../../' + path, import.meta.url);
const hook = registerHooks({
  resolve(name, context, next) {
    if (name === '@tide3d/three' || name === '@tide3d/engine') {
      const dir = name === '@tide3d/three' ? 'target/tide3d-three' : 'packages/engine';
      return next(file(dir + '/index.js').href, context);
    }
    if (name.startsWith('./') && context.parentURL?.includes('/examples/solara/'))
      name = new URL(name + '.ts', context.parentURL).href;
    if (name.endsWith('.ts') && name.includes('/examples/solara/'))
      return { shortCircuit: true, url: name, format: 'module-typescript' };
    return next(name, context);
  },
});
const { route, lineup, pace, finish, closeTick, openTick, zone } =
  await import(file('examples/solara/course.ts'));
const { coupe, placeCar } = await import(file('examples/solara/cars.ts'));
hook.deregister();

initSync({ module: readFileSync(file('target/tide3d-three/backend_bg.wasm')) });
globalThis.__tideHost = { createSimulation: () => new Simulation() };

// Bound the actual coupe and its lights. Exclude the floor shadow and the
// player-only exhaust. Project the rotated local box, including pitch and lean.
const models = pace.map((_, i) => coupe(i + 1));
const bounds = new Box3().setFromObject(models[0].body.children[0]).expandByObject(models[0].stop);
const size = bounds.getSize(new Vector3());
const center = bounds.getCenter(new Vector3());
const poses = models.map(({ body }) => ({ matrix: body.matrixWorld.elements, c: new Vector3() }));
function radius(m, x, z) {
  return 0.5 * (
    size.x * Math.abs(x * m[0] + z * m[2]) +
    size.y * Math.abs(x * m[4] + z * m[6]) +
    size.z * Math.abs(x * m[8] + z * m[10])
  );
}
function projectedOverlap(a, b) {
  const dx = a.c.x - b.c.x, dz = a.c.z - b.c.z;
  if (dx * dx + dz * dz > size.lengthSq()) return false;
  // Every edge of a projected box is parallel to a projected local axis.
  for (const m of [a.matrix, b.matrix]) {
    for (let i = 0; i < 12; i += 4) {
      const x = -m[i + 2], z = m[i];
      if ((x || z) && Math.abs(x * dx + z * dz) >= radius(a.matrix, x, z) + radius(b.matrix, x, z))
        return false;
    }
  }
  return true;
}

function* orders(values) {
  if (values.length === 0) return yield [];
  for (const head of values)
    for (const tail of orders(values.filter((n) => n !== head))) yield [head, ...tail];
}

const ticks = 4500;
function run(speeds) {
  const flow = new Flow(lineup(speeds));
  const runs = new Uint16Array(speeds.length ** 2);
  let near = 0, longest = 0, overlap = 0, intrusions = 0, passes = 0, peakWaiting = 0;
  let released, progress;
  try {
    for (let tick = 1; tick <= ticks; tick++) {
      const closed = tick >= closeTick && tick < openTick;
      const before = flow.agents;
      const stats = flow.step(closed);
      const cars = flow.agents;
      assert.equal(stats.tick, tick);
      assert.equal(cars.length, speeds.length);
      if (closed) peakWaiting = Math.max(peakWaiting, stats.waiting);
      if (tick === openTick) released = before.map((a) => a.s);
      if (tick === openTick + 119)
        progress = Math.min(...cars.map((a, i) => a.s - released[i]));
      for (let i = 0; i < cars.length; i++) {
        const a = cars[i];
        assert.ok(a.id === i && a.s >= before[i].s && Number.isFinite(a.s + a.x + a.speed));
        // Nobody has reached the entrance when this scenario closes the lane.
        const d = route.gap(a.s, zone.start);
        if (closed && d >= 0 && d < zone.end - zone.start && a.x * zone.side > 0) intrusions++;
        const model = models[i];
        placeCar(model, { ...a, v: a.speed, vx: (a.x - before[i].x) * 60 });
        model.body.updateWorldMatrix(true, false);
        poses[i].c.copy(center).applyMatrix4(model.body.matrixWorld);
        for (let j = 0; j < i; j++) {
          const b = cars[j], key = i * cars.length + j;
          if ((a.s - b.s) * (before[i].s - before[j].s) < 0) passes++;
          if (Math.abs(route.gap(a.s, b.s)) < 4.33 && Math.abs(a.x - b.x) < 2.05) {
            near++;
            longest = Math.max(longest, ++runs[key]);
          } else runs[key] = 0;
          if (projectedOverlap(poses[i], poses[j])) overlap++;
        }
      }
    }
    const { changes, violations } = flow.stats;
    assert.equal(passes, flow.stats.passes);
    const completed = flow.agents.filter((a) => a.s >= finish).length;
    return {
      speeds, passes, changes, peakWaiting, near, longest, overlap, intrusions, violations,
      minMetersAfterRelease: progress, completed,
    };
  } finally {
    flow.dispose();
  }
}
const results = Array.from(orders(pace), run);
const original = results.at(-1), reversed = results[0];
const sum = (field) => results.reduce((n, r) => n + r[field], 0);
const report = {
  source: 'Rust/Wasm Flow', grids: results.length, ticks, length: route.length,
  gap: lineup().gap, closeTick, openTick, projectedBoxXYZ: size.toArray(),
  passes: sum('passes'), changes: sum('changes'), nearPairTicks: sum('near'),
  longestNearTicks: Math.max(...results.map((r) => r.longest)),
  projectedOverlapPairTicks: sum('overlap'),
  intrusions: sum('intrusions'), violations: sum('violations'),
  minMetersAfterRelease: Math.min(...results.map((r) => r.minMetersAfterRelease)),
  completed: sum('completed'), original, reversed, results,
};
console.log(JSON.stringify(report));
assert.equal(results.length, 120);
assert.equal(report.completed, 600);
assert.equal(report.nearPairTicks, 0);
assert.equal(report.projectedOverlapPairTicks, 0);
assert.equal(report.intrusions + report.violations, 0);
assert.ok(report.minMetersAfterRelease > 20);
assert.equal(original.passes, 0);
assert.ok(reversed.passes >= 10 && reversed.changes > 0 && reversed.peakWaiting > 0);
