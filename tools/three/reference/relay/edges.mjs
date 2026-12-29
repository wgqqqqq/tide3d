// Optional headless QuickJS checks. Run from the repository root.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const out = resolve(process.env.RELAY_OUT || 'target/relay');
const key = 'relay.23.v2';
const initial = { x: -2, lit: false, cells: 1, uses: 0 };
// Name, input, final x, powered, write ticks, ends with reset.
const cases = [
  ['wall_use_save', 'D:26,DEP:1', 0.66, true, [27]],
  ['early_use_save', 'D:25,DEP:1', 0.6, false, [26]],
  ['hold_early', 'D:25,DE:50,DEP:1', 0.66, false, [76]],
  ['retreat_use', 'D:80,AEP:1', 0.56, false, [81]],
  ['retreat_then_approach', 'D:100,A:7,D:6,DEP:1', 0.66, true, [114]],
  ['retreat_stays_lit', 'D:26,DEP:1,A:6,AEP:1', -0.04, true, [27, 34]],
  ['use_save_repeated', 'D:26,DEP:1,-:1,EP:1,A:12,D:11,DEP:1', 0.66, true, [27, 29, 53]],
  ['left_stop', 'A:100,AEP:1', -3.66, false, [101]],
  ['left_retreat', 'A:100,DP:1', -3.56, false, [101]],
  ['left_reapproach', 'A:100,D:15,A:14,AEP:1', -3.66, false, [130]],
  ['left_to_right', 'A:100,D:43,DEP:1', 0.66, true, [144]],
  ['opposite', 'D:10,AD:40,ADP:1', -1, false, [51]],
  ['reset_only', 'D:26,DEP:1,-:1,R:1', -2, false, [27, 29], true],
  ['reset_all', 'D:26,DEP:1,-:1,RDEP:1', -2, false, [27, 29], true],
  ['reset_at_threshold', 'D:26,RDEP:1', -2, false, [27], true],
  ['reset_next_move', 'D:26,DEP:1,-:1,RDEP:1,-:1,AP:1', -2.1, false, [27, 29, 31]],
  ['reset_reuse', 'D:26,DEP:1,-:1,RDEP:1,D:26,DEP:1', 0.66, true, [27, 29, 56]],
];

function check(id, [name, input, x, lit, writes, reset = false]) {
  const entry = join('examples/relay-station', id + '.ts');
  const args = ['tools/three/native/check-save.mjs', entry, '--input', input];
  const child = spawnSync(process.execPath, args, { encoding: 'utf8' });
  if (child.error) throw child.error;
  assert.ok(child.stdout, child.stderr);
  const r = JSON.parse(child.stdout);
  // check-save rejects unchanged fields even when R correctly saves a fresh game.
  assert.equal(r.error?.code, reset ? 'UNCHANGED' : undefined, r.error?.message);
  assert.equal(r.ok, !reset);
  assert.equal(child.status, reset ? 1 : 0);
  assert.equal(r.slot.key, key);
  assert.ok(r.slot.bytes > 0);
  assert.equal(r.save.tick, writes.at(-1));
  assert.deepEqual(r.save.io, [
    { op: 'read', key, tick: 0, hit: false },
    ...writes.map((tick) => ({ op: 'write', key, tick })),
  ]);
  assert.notEqual(r.save.pid, r.reload.pid);
  assert.equal(r.reload.tick, 0);
  assert.deepEqual(r.reload.io, [{ op: 'read', key, tick: 0, hit: true }]);
  assert.deepEqual(r.initial, initial);
  const { x: position, ...state } = r.saved;
  assert.ok(Number.isFinite(position) && Math.abs(position - x) < 0.01, 'x = ' + position);
  assert.deepEqual(state, { lit, cells: Number(!lit), uses: Number(lit) });
  assert.deepEqual(r.restored, r.saved);
  if (reset) assert.deepEqual(r.restored, initial);
  assert.deepEqual(r.differences, []);
  return {
    id,
    name,
    input,
    writes,
    slot: r.slot,
    restored: r.restored,
    result: r.error?.code ?? 'OK',
  };
}

mkdirSync(out, { recursive: true });
const rows = [];
for (const id of ['one', 'two', 'three']) {
  for (const test of cases) {
    try {
      rows.push(check(id, test));
    } catch (error) {
      console.error(id, test[0], test[1]);
      throw error;
    }
  }
  console.log(id, cases.length, 'QuickJS input and reload checks passed');
}
writeFileSync(join(out, 'edges.json'), JSON.stringify(rows, null, 2) + '\n');
