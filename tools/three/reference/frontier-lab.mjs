import assert from 'node:assert/strict';
import { checkGame } from './game-check.mjs';
const driver = `
const read=()=>game.levels.gameplay().components.lab;
let draw,seen;
const at=(label,visits=1)=>s=>{
 if(!s.ready||s.pending||s.active.length!==1||s.visits!==visits||s.notice!==label)return false;
 if(seen!==label+visits){seen=label+visits;draw=game.renderer.info.render.frame}
 return draw!==game.renderer.info.render.frame;
};
const stops=[
 ['preview',at('BUILD PREVIEW'),()=>tap('KeyE')],
 ['turn',at('TURN 90'),()=>tap('Space')],
 ['built',at('BUILT AND SAVED'),()=>tap('Space')],
 ['conflict',at('PLOT OCCUPIED'),()=>tap('KeyJ')],
 ['damage',at('HIT AND SAVED'),()=>tap('KeyN')],
 ['away',at('HOME UNLOADED'),()=>tap('KeyN')],
 ['return',at('CABIN RESTORED'),()=>tap('KeyX')],
 ['remove',at('REMOVED AND REFUNDED'),()=>tap('KeyL')],
 ['load',at('CABIN RESTORED',2),()=>tap('KeyH')],
 ['repair',at('FIXED AND SAVED',2),()=>tap('KeyX')],
 ['refund',at('REMOVED AND REFUNDED',2),()=>tap('Space')],
 ['detour',at('BUILT AND SAVED',2)]
];
`;
export const result = await checkGame(
  'frontier-lab',
  driver,
  'preview turn built conflict damage away return remove load repair refund detour'.split(' '),
  (rows) => {
    assert.deepEqual(
      rows.map((r) => r.wood),
      [5, 5, 2, 2, 2, 2, 2, 5, 2, 2, 5, 2],
    );
    assert.deepEqual(
      rows.map((r) => r.live),
      [0, 0, 1, 1, 1, 0, 1, 0, 1, 1, 0, 1],
    );
    assert.deepEqual(
      rows.map((s) => s.hp),
      [0, 0, 2, 2, 1, 1, 1, 0, 1, 2, 0, 2],
    );
    for (const s of rows) {
      const detour = s.capture === 'detour';
      assert.equal(s.scale, s.live ? s.hp / 2 : 0);
      assert.equal(s.covered, !!s.live);
      assert.equal(s.route, s.live ? (detour ? 11 : 0) : 7);
      assert.equal(s.landmarks, 1);
      assert.deepEqual(s.active, [s.capture === 'away' ? 'ice' : 'pine']);
      assert.equal(s.buildings, s.wood === 2 ? 1 : 0);
      assert.equal(s.solid, s.live);
      assert.equal(s.long, detour ? 0 : s.live);
      assert.equal(s.side, detour ? 1 : 0);
    }
    assert.deepEqual(rows[0].loads, [1, 1]);
  },
);
