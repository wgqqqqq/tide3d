import { readFile } from 'node:fs/promises';
import { transform } from 'esbuild';
import assert from 'node:assert/strict';

const { code } = await transform(await readFile(new URL('course.ts', import.meta.url), 'utf8'), {
  loader: 'ts',
  format: 'esm',
});
const { road, lap, verge, Run, stops } = await import(
  'data:text/javascript;base64,' + Buffer.from(code).toString('base64')
);
for (let i = -100; i < lap; i += 0.25) {
  const a = road(i),
    b = road(i + lap),
    c = road(i + 0.25);
  assert(Math.hypot(a.x - b.x, a.z - b.z) < 1e-8);
  assert(Math.abs(Math.hypot(c.x - a.x, c.z - a.z) - 0.25) < 1e-5);
  const curb = road(i, 8.6);
  assert(Math.abs(verge(curb.x, curb.z) + 8.6) < 1e-8);
}
for (const hz of [10, 30, 60, 120]) {
  for (const strategy of ['parcel', 'barrier']) {
    const run = new Run();
    for (let i = 0; !run.done && i < hz * 90; i++) {
      const gate = stops[run.next];
      if (gate) run.steer(gate[strategy] / 12);
      run.step(1 / hz);
    }
    assert(run.done);
    if (strategy === 'parcel') {
      assert.equal(run.lives, 3);
      assert.equal(run.distance, lap);
      assert.equal(run.score, 28);
    } else {
      assert.equal(run.score, 0);
      assert.equal(run.lives, 0);
      assert.equal(run.next, 3);
    }
    const snapshot = { ...run };
    run.step(1 / hz);
    assert.deepEqual({ ...run }, snapshot);
  }
}
console.log(
  'Course, lane geometry, 28 deliveries, collisions and terminal state passed at 10/30/60/120 Hz.',
);
