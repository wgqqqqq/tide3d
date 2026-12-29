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
 ['conflict',at('PLOT OCCUPIED'),()=>tap('KeyN')],
 ['away',at('HOME UNLOADED'),()=>tap('KeyN')],
 ['return',at('CABIN RESTORED'),()=>tap('KeyX')],
 ['remove',at('REMOVED AND REFUNDED'),()=>tap('KeyL')],
 ['load',at('CABIN RESTORED',2)]
];
`;
export const result = await checkGame(
  'frontier-lab',
  driver,
  'preview turn built conflict away return remove load'.split(' '),
  (rows) => {
    assert.deepEqual(
      rows.map((r) => r.wood),
      [5, 5, 2, 2, 2, 2, 5, 2],
    );
    assert.deepEqual(
      rows.map((r) => r.live),
      [0, 0, 1, 1, 0, 1, 0, 1],
    );
    for (const s of rows) {
      assert.equal(s.landmarks, 1);
      assert.deepEqual(s.active, [s.capture === 'away' ? 'ice' : 'pine']);
      assert.equal(s.buildings, s.wood === 2 ? 1 : 0);
      assert.equal(s.solid, s.live);
      assert.equal(s.long, s.live);
      assert.equal(s.side, 0);
      assert.equal(s.turn, s.capture === 'preview' ? 0 : 1);
    }
    assert.deepEqual(rows[0].loads, [1, 1]);
  },
);
