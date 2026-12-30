// The game contains no replay-specific code. Keep the same entry and bundle
// for the unrendered control, full WebGPU run and native Metal run.
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { load } from '../../agent/archive.mjs';
import { run } from '../../agent/host.mjs';
import { replay } from '../../agent/replay.mjs';

const ticks = 1800;
const levelTicks = [
  1,
  3,
  17,
  18,
  100,
  174,
  232,
  253,
  302,
  445,
  562,
  610,
  651,
  768,
  815,
  816,
  1010,
  1100,
  1141,
  1205,
  1235,
  1432,
  1530,
  ticks,
];
function positions(row, walkers) {
  return new Map([
    ...walkers.map(([key, x, z]) => [key, [x, z]]),
    ...row.vehicles.map(([id, , , , x, z]) => [row.keys[id], [x, z]]),
  ]);
}

function verifyTracking(checkpoints) {
  const frames = checkpoints.map(({ tick, state }) => {
    const row = state.components.harbor;
    const crowd = state.components.promenade;
    const { walkers } = crowd;
    const actors = positions(row, walkers);
    assert.equal(actors.size, walkers.length + 3);
    assert.equal(crowd.tick, tick);
    assert.deepEqual(actors.get(row.tracked), row.position);
    if (row.selected >= 0) assert.equal(row.goal, row.vehicles[row.selected][3]);
    return {
      tick,
      id: row.tracked,
      slot: walkers.findIndex(([key]) => key === row.tracked),
      wide: row.wide,
      actors,
    };
  });
  const witnesses = frames.filter(({ tick }) => tick >= 1100 && tick <= 1235);
  const [near, wide, later, back] = witnesses;
  assert.deepEqual(
    witnesses.map((row) => row.wide),
    [false, true, true, false],
  );
  assert.match(near.id, /^walker-/);
  assert(witnesses.every((row) => row.id === near.id && row.slot >= 0));
  assert(near.actors.size < 100 && back.actors.size < 100);
  assert.notEqual(near.slot, wide.slot);
  assert.notEqual(back.slot, later.slot);
  assert.equal(wide.actors.size, 100);
  assert.equal(later.actors.size, 100);
  for (const [key, point] of wide.actors) {
    assert(later.actors.has(key));
    assert.notDeepEqual(point, later.actors.get(key), key + ' did not move');
  }
  return {
    moving: wide.actors.size,
    interval: [wide.tick, later.tick],
    tracked: near.id,
    views: witnesses.map(({ tick, id, slot, actors }) => ({
      tick,
      slot,
      submitted: actors.size,
      xzCm: actors.get(id),
    })),
  };
}

function verify(final, checkpoints) {
  assert.deepEqual(final.diagnostics, []);
  const history = Object.fromEntries(
    checkpoints.map(({ tick, state }) => [tick, state.components.harbor]),
  );
  for (const t of levelTicks) {
    const row = history[t];
    assert.equal(row.violations, 0);
    assert.deepEqual([row.receipts, row.stock, row.arrival], t < 816 ? [0, 0, null] : [1, 1, 816]);
  }
  // Raycast through the centre-most vehicle, cycle and follow the new ID.
  assert.deepEqual(
    [1, 3, 302, 651, 1010, 1432].map((t) => history[t].selected),
    [2, 0, 1, 2, 0, 1],
  );
  assert.deepEqual(
    [17, 18, 610, 1432, 1530].map((t) => history[t].closed),
    [false, true, false, true, false],
  );
  assert.equal(history[18].rerouted, 2);
  assert.deepEqual(history[232].vehicles[0].slice(1, 4), [4, 5, 3]);
  assert(history[174].x > history[1].x);
  assert.equal(history[174].x, history[232].x);
  assert.equal(history[174].z, history[232].z);
  assert.notDeepEqual(history[174].vehicles, history[232].vehicles);
  assert(history[253].z < history[232].z);
  assert(history[562].x < history[253].x);
  assert(history[562].facing < 0 && history[174].facing > 0);
  // The first truck already has a return route before entering the depot.
  const distance = (t) => Math.hypot(history[t].vehicles[0][4] - 1200, history[t].vehicles[0][5]);
  assert.equal(history[815].vehicles[0][3], 0);
  assert(distance(815) > 130 && distance(816) < 130);
  assert.equal(final.components.harbor.receipts, 1);
  assert.equal(final.components.harbor.stock, 1);
  return {
    arrival: history[ticks].arrival,
    rerouted: history[ticks].rerouted,
    receipts: 1,
    checkpoints: levelTicks.length,
    selected: history[ticks].selected,
    tracking: verifyTracking(checkpoints),
  };
}

const out = process.argv[2] || 'target/r51/harbor';
const summary = await replay({
  entry: 'examples/lantern-harbor/main.ts',
  input: 'examples/lantern-harbor/replay.json',
  ticks,
  stillTick: 1141,
  levelTicks,
  verify,
  out,
});

// Remove only closure inputs. A timer keyed to the replay would fail here.
const { bundle, record } = await load(process.cwd(), summary.logic.runId);
const straight = {
  bundle,
  events: record.input.events.filter((e) => e.action !== 'bridge'),
  seed: summary.seed,
  ticks,
  capture: false,
};
const control = await run({ ...straight, host: 'macos', headless: true, frames: 0 });
const web = await run({ ...straight, host: 'web', headless: false, frames: 1 });
assert.deepEqual(web.diagnostics, []);
assert.deepEqual(control.diagnostics, []);
const direct = control.snapshots.at(-1).components.harbor;
assert.deepEqual(web.snapshots.at(-1).components.harbor, direct);
assert.deepEqual([direct.receipts, direct.stock, direct.rerouted], [1, 1, 0]);
assert.equal(direct.arrival, 466);
const comparison = {
  buildId: summary.buildId,
  straightTick: direct.arrival,
  straightWebTick: web.snapshots.at(-1).components.harbor.arrival,
  detourTick: summary.gameplay.arrival,
  receipts: direct.receipts,
};
await writeFile(join(out, 'routes.json'), JSON.stringify(comparison, null, 2) + '\n');
await writeFile(
  join(out, 'tracking.json'),
  JSON.stringify(
    {
      buildId: summary.buildId,
      ...summary.gameplay.tracking,
    },
    null,
    2,
  ) + '\n',
);
console.log(JSON.stringify({ out, comparison, ...summary }));
