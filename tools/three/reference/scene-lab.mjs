import assert from 'node:assert/strict';
import { checkGame } from './game-check.mjs';

// A fresh GLB can arrive after a draw. Allow the next draw to display it.
const driver = `
const read=()=>game.levels.gameplay().components.lab;
let observed;
function frame(s) {
  const draw=game.renderer.info.render.frame;
  if(observed?.state!==s.state || observed.model!==s.model || observed.late!==s.late){
    observed={...s,draw};
  }
  return observed.draw!==draw;
}
const loaded=(s,name)=>s.state==='MOUNTED'&&s.model===name&&s.current&&frame(s);
const stops=[
  ['wasp',s=>loaded(s,'Wasp'),()=>tap('KeyN')],
  ['archon',s=>loaded(s,'Archon'),()=>tap('KeyX')],
  ['empty',s=>s.state==='EMPTY',()=>tap('KeyB')],
  ['fault',s=>s.state==='ERROR',()=>tap('KeyN')],
  ['retry',s=>loaded(s,'Archon'),()=>tap('KeyR')],
  ['reenter',s=>s.late===1&&loaded(s,'Wasp')],
];
`;
export const result = await checkGame(
  'scene-lab',
  driver,
  ['wasp', 'archon', 'empty', 'fault', 'retry', 'reenter'],
  (rows) => {
    assert.match(rows[3].error, /TIDE_SCENE_ASSET.*display.*MissingPart/);
    for (const row of rows) {
      const attached = row.state === 'MOUNTED';
      assert.equal(row.display, attached);
      assert.equal(row.solid, attached);
      assert.equal(row.current, attached);
      assert.equal(row.beacons, attached ? 2 : 0);
    }
  },
);
