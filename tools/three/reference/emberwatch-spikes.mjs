import assert from 'node:assert/strict';
import { checkGame } from './game-check.mjs';

// Build a hearth and a weak barricade on its north side. The first wave
// supplies both remaining hits. The keeper never attacks.
const driver = `
let walking;
function travel(action,to) {
  game.input.set(action,true);
  walking={action,to};
}
game.onTick(()=>{
  if(walking && walking.to(game.levels.gameplay().components.run.z)){
    game.input.set(walking.action,false);
    walking=null;
  }
});
const read=()=>{
 const state=game.levels.gameplay().components.run;
 const solids=game.physics.overlapSphere([0,.57,-3],.1).filter(b=>b.object.userData.buildingId).length;
 return {phase:state.phase,frame:state.frame,z:state.z,wood:state.resources.wood,fire:state.hearthHp,
         solids,hp:state.buildings.find(b=>b.key==='fence')?.hp??null,
         enemies:state.enemies,kills:state.kills,active:state.campActive,feedback:state.feedback};
};
const stops=[
 ['ready',s=>s.phase==='ready',()=>{game.input.set('interact',true);travel('up',z=>z<=-8)}],
 ['wood',s=>!walking&&s.z<=-8,()=>{game.input.set('interact',false);travel('down',z=>z>=0)}],
 ['site',s=>!walking&&s.z>=0,()=>{tap('Digit3');tap('KeyF')}],
 ['built',s=>s.hp===36,()=>tap('KeyJ')],
 ['hit',s=>s.hp===24,()=>tap('KeyJ')],
 ['weak',s=>s.hp===12,()=>travel('down',z=>z>=2.95)],
 ['south',s=>!walking&&s.z>=2.95,()=>{tap('Digit1');tap('KeyF')}],
 ['fire',s=>s.fire===100],
 ['dark',s=>s.phase==='night'&&s.enemies.length===2,()=>tap('KeyU')],
 ['locked',s=>s.feedback.includes('LOCKED')],
 ['bite',s=>s.hp===3&&s.enemies.some(e=>e.hp===1)],
 ['breach',s=>s.hp===null&&!s.solids&&s.kills===1],
];
`;
export const result = await checkGame(
  'emberwatch',
  driver,
  'ready wood site built hit weak south fire dark locked bite breach'.split(' '),
  (rows) => {
    const s = Object.fromEntries(rows.map((r) => [r.capture, r]));
    assert.equal(s.built.wood, 14);
    for (const row of rows.slice(7)) {
      assert.equal(row.active, true);
      assert.equal(row.wood, 10);
      assert.equal(row.solids, Number(row.hp !== null));
    }
    assert.equal(s.dark.hp, 12);
    assert.equal(s.bite.kills, 0);
    assert.equal(s.breach.enemies.length, 1);
    assert.equal(s.breach.phase, 'night');
  },
  { gapTicks: 2500, waitMs: 90000, nativeMs: 150000 },
);
