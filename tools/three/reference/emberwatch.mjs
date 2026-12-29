import assert from 'node:assert/strict';
import { checkGame } from './game-check.mjs';

// Hold movement through fixed ticks, including slow frames. No teleports or clock edits.
const driver = `
const read=()=>game.levels.gameplay().components.run;
// Long presses use the replay source. A window blur releases physical keys.
// Discrete presses still travel through the host keyboard bindings.
const sustain=(code,down)=>game.input.set(keys[code],down);
let walking;
function walk(key,arrived){
  walking={key,arrived};
  sustain(key,true);
}
game.onTick(()=>{
  if(walking&&walking.arrived(read())){
    sustain(walking.key,false);
    walking=null;
  }
});
const stops=[
 ['ready',s=>s.phase==='ready',()=>{sustain('KeyE',true);walk('KeyW',s=>s.z<=-8)}],
 ['gather',s=>!walking&&s.z<=-8,()=>{sustain('KeyE',false);walk('KeyS',s=>s.z>=2.91)}],
 ['camp',s=>!walking&&s.z>=2.91,()=>tap('Digit1')],
 ['preview',s=>s.preview?.ok,()=>tap('KeyF')],
 ['fire',s=>s.buildings.length===1,()=>tap('Digit2')],
 ['occupied',s=>s.preview?.reason==='occupied',()=>{tap('KeyB');tap('KeyP')}],
 ['paused',s=>s.phase==='paused',()=>tap('KeyP')],
 ['resume',s=>s.phase==='day',()=>tap('KeyK')],
 ['saved',s=>s.feedback.includes('SAVED'),()=>tap('KeyX')],
 ['refund',s=>s.buildings.length===0,()=>tap('KeyL')],
 ['load',s=>s.buildings.length===1&&s.feedback.includes('RESTORED'),()=>walk('KeyW',s=>s.z<=2)],
 // Walk around the harvested stumps at (+/-1.65, 3).
 ['path',s=>!walking&&s.z<=2,()=>walk('KeyA',s=>s.x<=-3.92)],
 ['west',s=>!walking&&s.x<=-3.92,()=>{tap('Digit2');tap('KeyF')}],
 ['tower',s=>s.buildings.length===2,()=>walk('KeyD',s=>s.x>=3.92)],
 ['east',s=>!walking&&s.x>=3.92,()=>{tap('Digit2');tap('KeyF')}],
 ['defence',s=>s.buildings.length===3,()=>walk('KeyA',s=>s.x<=.06)],
 ['day',s=>!walking&&Math.abs(s.x)<.3&&s.z<=2,()=>sustain('Space',true)],
 ['night',s=>s.phase==='night'&&s.time>=38.6],
 ['crown',s=>s.upgrade],
 ['boss',s=>s.enemies.some(e=>e.boss)&&s.time>=66],
 ['siege',s=>s.wave===6&&s.time>=82],
 ['won',s=>s.phase==='won',()=>{sustain('Space',false);tap('KeyR')}],
 ['retry',s=>s.phase==='ready',()=>tap('KeyE')],
 ['cold',s=>s.phase==='night'&&s.hp<70],
 ['lost',s=>s.phase==='lost',()=>tap('KeyR')],
 ['restart',s=>s.phase==='ready'],
];
`;
const tags =
  'ready gather camp preview fire occupied paused resume saved refund load path west tower east defence day night crown boss siege won retry cold lost restart'.split(
    ' ',
  );
export const result = await checkGame(
  'emberwatch',
  driver,
  tags,
  (rows) => {
    const s = Object.fromEntries(rows.map((r) => [r.capture, r]));
    assert.deepEqual(s.gather.resources, { wood: 16, amber: 12 });
    assert.equal(s.gather.nodes.filter((n) => !n.ready).length, 8);
    assert.deepEqual(s.fire.resources, { wood: 12, amber: 10 });
    assert.equal(s.fire.buildings[0].key, 'hearth');
    assert.equal(s.fire.buildings[0].x, 0);
    assert.equal(s.fire.buildings[0].z, 0);
    assert.deepEqual(s.occupied.buildings, s.fire.buildings);
    assert.equal(s.paused.selection, null);
    assert.deepEqual(s.refund.resources, s.gather.resources);
    assert.deepEqual(s.load.buildings, s.saved.buildings);
    assert.deepEqual(s.load.resources, s.saved.resources);
    assert.ok(Math.abs(s.load.frame - s.saved.frame) < 8 && s.load.frame < s.refund.frame);
    assert.deepEqual(
      s.defence.buildings.map((b) => [b.key, b.x, b.z]),
      [
        ['hearth', 0, 0],
        ['lantern', -4, -1],
        ['lantern', 4, -1],
      ],
    );
    assert.deepEqual(s.day.resources, { wood: 6, amber: 6 });
    assert.ok(s.night.enemies.length > 0);
    assert.ok(s.crown.kills >= 3);
    assert.ok(s.won.hp > 0 && s.won.hearthHp > 0 && s.won.upgrade);
    assert.equal(s.won.time, 86);
    assert.equal(s.lost.hp, 0);
    for (const row of [s.ready, s.retry, s.restart]) {
      assert.deepEqual(row.resources, { wood: 0, amber: 0 });
      assert.equal(row.buildings.length + row.enemies.length + row.kills + row.frame, 0);
      assert.equal(row.hp, 100);
      assert.equal(row.upgrade, false);
    }
  },
  { gapTicks: 2900, waitMs: 95000, nativeMs: 360000 },
);
