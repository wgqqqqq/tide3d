import assert from 'node:assert/strict';
import { checkGame } from './game-check.mjs';

const driver = `
const read=()=>game.levels.gameplay().components.lab;
let switchAt=0;
const stops=[
 ['idle',s=>s.ready&&s.base==='idle',()=>tap('Space')],
 ['both',s=>s.left>=.30&&s.right>.5],
 ['solo',s=>s.left>.7&&s.finished===1],
 ['done',s=>s.finished===2&&s.leftDelta<.01,()=>tap('KeyE')],
 ['reach',s=>s.linked&&s.inRange,()=>{switchAt=game.tick;tap('KeyC')}],
 ['run',s=>s.base==='run'&&game.tick>switchAt+25,()=>tap('KeyF')],
 ['limit',s=>s.far&&!s.inRange,()=>tap('KeyE')],
 ['release',s=>s.far&&!s.linked],
];
`;
export const result = await checkGame(
  'rigging-lab',
  driver,
  'idle both solo done reach run limit release'.split(' '),
  (rows) => {
    const [idle, both, solo, done, reach, run, limit, release] = rows;
    assert.equal(idle.duets, 0);
    for (const [i, s] of rows.entries()) {
      assert.ok(s.legDelta < 0.01);
      if (i) {
        assert.equal(s.duets, 1);
        assert.equal(s.sparks, 1);
        assert.equal(s.beats, 1);
      }
    }
    assert.ok(both.rightDelta > 20 && both.leftDelta > 4);
    assert.ok(solo.rightDelta < 0.01 && solo.leftDelta > 4);
    assert.equal(solo.right, -1);
    assert.equal(done.left, -1);
    assert.ok(done.rightDelta < 0.01);
    for (const s of [reach, run]) {
      assert.ok(s.inRange);
      assert.ok(s.gap < 1e-5);
    }
    assert.ok(limit.linked && limit.gap > 0.32 && limit.distance < 0.44 && limit.distance > 0.42);
    assert.ok(release.rightDelta < 0.01 && release.gap > 0.5);
  },
);
