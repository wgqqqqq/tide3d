import assert from 'node:assert/strict';
import { checkGame } from './game-check.mjs';

// Follow one real fence through storage and level replacement. Track the same
// physical location even after the object and its registration have gone away.
const driver = `
const read=()=>{
 const r=game.levels.gameplay().components.run;
 const b=r.buildings[0], node=b&&game.find(b.id);
 const scale=node?node.scale.y*node.children[0].scale.y:0;
 const solids=game.physics.overlapSphere([0,.57,7],.1).filter(b=>b.object.userData.buildingId).length;
 return {frame:r.frame,phase:r.phase,hp:b?.hp??null,id:b?.id??null,wood:r.resources.wood,active:r.campActive,
   feedback:r.feedback,solids,scale,selection:r.selection};
}
const stops=[
 ['ready',s=>s.phase==='ready',()=>game.input.set('interact',true)],
 ['wood',s=>s.wood===4,()=>{game.input.set('interact',false);tap('Digit3')}],
 ['preview',s=>s.selection==='fence',()=>tap('KeyF')],
 ['built',s=>s.hp===36,()=>tap('KeyJ')],
 ['hit',s=>s.hp===24,()=>tap('KeyU')],
 ['away',s=>s.active===false,()=>tap('KeyK')],
 ['saved',s=>!s.active,()=>tap('KeyU')],
 ['back',s=>s.active,()=>tap('KeyH')],
 ['repaired',s=>s.hp===36,()=>tap('KeyL')],
 ['loaded',s=>s.active===false&&s.hp===24,()=>tap('KeyU')],
 ['restored',s=>s.active,()=>tap('KeyJ')],
 ['critical',s=>s.hp===12,()=>tap('KeyJ')],
 ['destroyed',s=>s.hp===null,()=>{tap('Digit3');tap('KeyF')}],
 ['rebuild',s=>s.hp===36,()=>tap('KeyX')],
 ['refund',s=>s.hp===null,()=>tap('KeyR')],
 ['restart',s=>s.phase==='ready']
];
`;
export const result = await checkGame(
  'emberwatch',
  driver,
  'ready wood preview built hit away saved back repaired loaded restored critical destroyed rebuild refund restart'.split(
    ' ',
  ),
  (rows) => {
    const s = Object.fromEntries(rows.map((r) => [r.capture, r]));
    for (const r of rows) {
      const live = r.hp !== null && r.active;
      assert.equal(r.solids, Number(live), r.capture);
      if (!live) assert.equal(r.scale, 0);
      else if (r.hp === 36) assert.equal(r.scale, 1);
      else assert.ok(r.scale > 0 && r.scale < 1, r.capture);
    }
    assert.equal(s.away.frame, s.saved.frame);
    assert.equal(s.away.frame, s.loaded.frame);
    for (const r of rows.slice(4, 12)) assert.equal(r.id, s.built.id);
    assert.equal(s.hit.scale, s.back.scale);
    assert.equal(s.hit.scale, s.restored.scale);
    assert.equal(s.destroyed.wood, 2);
    assert.equal(s.rebuild.wood, 0);
    assert.notEqual(s.rebuild.id, s.built.id);
    assert.equal(s.refund.wood, 2);
    assert.equal(s.restart.wood, 0);
  },
);
