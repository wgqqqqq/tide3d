import assert from 'node:assert/strict';
import { checkGame } from './game-check.mjs';

const driver = `
const read=()=>game.levels.gameplay().components?.lab??{};
const stops=[
 ['detour',s=>s.length===16,()=>tap('KeyB')],
 ['sealed',s=>s.mounted&&s.a&&s.b,()=>tap('Space')],
 ['waiting',s=>s.status==='blocked',()=>tap('KeyU')],
 ['unload',s=>!s.mounted&&s.status==='moving',()=>tap('KeyU')],
 ['again',s=>s.mounted&&s.mounts===2&&s.status==='blocked',()=>tap('KeyU')],
 ['unload2',s=>!s.mounted&&s.mounts===2,()=>tap('KeyU')],
 ['mount',s=>s.mounted&&s.mounts===3&&s.status==='blocked',()=>tap('KeyB')],
 ['bridge',s=>s.status==='moving'&&s.crossing===5],
 ['arrived',s=>s.status==='arrived',()=>tap('KeyA')],
 ['direct',s=>s.length===10&&s.mounted,()=>tap('KeyR')],
 ['reset',s=>s.status==='idle'&&s.a&&!s.b],
];
`;
export const result = await checkGame(
  'barrier-lab',
  driver,
  'detour sealed waiting unload again unload2 mount bridge arrived direct reset'.split(' '),
  (rows) => {
    for (const s of rows) {
      assert.equal(s.locks, Number(s.mounted));
      assert.equal(s.active, s.locks);
      assert.deepEqual(s.cells, [s.a, s.b]);
      assert.deepEqual(s.colliders, [Number(s.a), Number(s.b)]);
      assert.equal(s.length, !s.a ? 10 : s.b ? 0 : 16);
    }
    assert.equal(rows[2].x, -5);
    assert.equal(rows[3].b, true);
    assert.equal(rows[5].b, true);
    assert.equal(rows[8].crossing, 5);
    assert.equal(rows[8].x, 5);
    assert.equal(rows.at(-1).x, -5);
  },
);
