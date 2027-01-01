import assert from 'node:assert/strict';
import test from 'node:test';
import { waitCycles } from './harbor/gridlock.ts';

// Head at the stop line, 1 m spacing, 1.5 m left for the next entrant.
function queue(from, to, goal, progress = [3.5, 2.5, 1.5]) {
  return progress.map((p, i) => ({
    key: from + '-' + to + '-' + i,
    from,
    to,
    goal,
    speed: 0,
    progress: p,
  }));
}

function inspect(agents, closed = -1, length = 4.5) {
  const plans = new Map(
    agents.map(({ key, from, goal }) => [key, { from, destinationSite: { node: goal } }]),
  );
  const roads = {
    path: (start, end, edge) => (edge === 7 && start === 1 ? [] : [start, end]),
  };
  return waitCycles(agents, plans, roads, closed, length, 1);
}

test('a pair of full return lanes blocks feeders without counting the feeders twice', () => {
  const incoming = queue(2, 0, 1, [3.5]);
  const a = queue(0, 1, 1);
  const b = queue(1, 0, 0);
  const spare = queue(4, 3, 2, [3.5]);
  const snapshot = [...incoming, ...a, ...b.reverse(), ...spare];
  const before = structuredClone(snapshot);
  const { cycles, members, lanes } = inspect(snapshot);
  assert.deepEqual(snapshot, before);
  assert.equal(lanes, 3);
  assert.equal(members.length, 7);
  assert.deepEqual(members.toSorted(), [...incoming, ...a, ...b].map((p) => p.key).toSorted());
  assert.deepEqual(cycles, [
    [
      { from: 0, to: 1, count: 3, head: '0-1-0', tail: '0-1-2', tailProgress: 1.5 },
      { from: 1, to: 0, count: 3, head: '1-0-0', tail: '1-0-2', tailProgress: 1.5 },
    ],
  ]);
  const second = inspect([...snapshot, ...queue(8, 9, 9), ...queue(9, 8, 8)]);
  assert.equal(second.cycles.length, 2);
  assert.equal(second.members.length, 13);
});

test('loss of a route, a moving queue, slack or an available exit breaks the wait cycle', () => {
  const a = queue(0, 1, 1);
  const b = queue(1, 0, 0);
  const empty = { cycles: [], members: [], lanes: 0 };
  assert.deepEqual(inspect([...a, ...b], 7), empty);
  assert.deepEqual(inspect([...a, ...b.slice(0, 2)]), empty);
  assert.deepEqual(inspect([...a, ...queue(1, 0, 0, [3.5, 1.5])]), empty);
  assert.deepEqual(inspect([...a, ...queue(1, 0, 0, [3.4, 2.4, 1.4])]), empty);
  // At exactly twice the gap the junction admits the new vehicle.
  assert.deepEqual(
    inspect([...queue(0, 1, 1, [3, 2]), ...queue(1, 0, 0, [3, 2, 1])], -1, 4),
    empty,
  );
  a[1].speed = 0.01;
  assert.deepEqual(inspect([...a, ...b]), empty);
});
