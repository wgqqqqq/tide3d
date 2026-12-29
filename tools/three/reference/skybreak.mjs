import assert from 'node:assert/strict';
import { checkGame } from './game-check.mjs';

// Gameplay and controls come from the real game. Only the test bundle drives
// the inputs. Hand off time-sensitive keys in fixed steps between screenshots.
const driver = `
const state=()=>game.levels.gameplay().components.run;
const read=()=>{const t=game.renderer.info.tide;
 return {...state(), audio:globalThis.__tideHost.soundStatus?.(), skins:t.gpuSkins,maps:t.surfaceBatches,
     probe:t.environmentMap,pending:t.pendingSurfaceMaps,panels:t.overlayMeshes};
};
const touch=globalThis.__tideHost.touch;
let scouting=false,boarding=false,approach=false,defend=false,duel=false;
game.onTick(()=>{
 const s=state();
 if(!s.ready)return;
 if(scouting&&s.z<=3.7){pressKey('KeyW',false);scouting=false}
 if(defend&&s.charge>=.86){tap('KeyQ');defend=false}
 if(boarding&&s.z<=-13.1){touch(4,'end',.15,.32);boarding=false}
 if(approach&&s.z<=-25.4){touch(9,'start',.69,.9);touch(9,'end',.69,.9);approach=false}
 if(duel&&s.z<=-31){pressKey('KeyW',false);duel=false}
});
const stops=[
 ['start',s=>game.tick>=16&&s.ready&&s.grounded&&!s.pending&&s.skins>0,()=>{
   pressKey('KeyL',true);
 }],
 ['track',s=>s.locked&&Math.abs(s.yaw)>.05,()=>{pressKey('KeyL',false);tap('KeyE')}],
 ['center',s=>!s.locked&&s.yaw===0,()=>{
   touch(5,'start',.75,.25);touch(5,'move',.82,.25);
 }],
 ['look',s=>s.yaw<-.3,()=>{touch(5,'cancel',.82,.25);tap('KeyE');scouting=true;pressKey('KeyW',true)}],
 ['warning',s=>s.yaw===0&&s.charge>.42],
 ['hurt',s=>s.hits===1&&s.action==='hurt',()=>{defend=true}],
 ['dodge',s=>s.dashes===1&&s.action==='dash'],
 ['evade',s=>s.evades>0,()=>{touch(7,'start',.89,.90)}],
 ['lock',s=>s.clip==='Strike'],
 ['first',s=>s.kills===1,()=>{boarding=true;touch(4,'start',.15,.63);touch(4,'move',.15,.32)}],
 ['ramp',s=>s.z<-1.75&&s.grounded],
 ['ferry',s=>s.riding&&s.ferry>.33],
 ['dock',s=>s.ferry===1&&s.riding,()=>{approach=duel=true;pressKey('KeyW',true)}],
 ['jump',s=>!s.grounded&&s.y>3.4],
 ['arena',s=>s.grounded&&s.z<-30&&s.kills>=4],
 ['break',s=>s.bossShield===0&&s.boss>0],
 ['gate',s=>s.kills===5,()=>{touch(7,'end',.89,.90);pressKey('KeyW',true)}],
 ['win',s=>s.outcome==='CLEARED',()=>{pressKey('KeyW',false);tap('KeyR')}],
 ['retry',s=>!s.outcome&&s.ready&&s.grounded&&!s.kills,()=>pressKey('KeyA',true)],
 ['fall',s=>s.outcome==='FELL',()=>{pressKey('KeyA',false);touch(8,'start',.5,.575);touch(8,'end',.5,.575)}],
 ['restart',s=>!s.outcome&&s.ready&&s.grounded&&s.clip==='Idle']
];
`;
const tags =
  'start track center look warning hurt dodge evade lock first ramp ferry dock jump arena break gate win retry fall restart'.split(
    ' ',
  );
await checkGame('skybreak', driver, tags, (rows) => {
  const { start, hurt, evade, ramp, ferry, dock, jump, win, retry, restart } = Object.fromEntries(
    rows.map((s) => [s.capture, s]),
  );
  assert.equal(start.probe, 'equirectangular');
  assert.ok(start.maps > 0);
  assert.equal(ramp.clip, 'Run');
  assert.equal(hurt.shield, 0);
  assert.equal(evade.hp, hurt.hp);
  assert.ok(ferry.z - dock.z > 1.5);
  assert.equal(jump.clip, 'Jump');
  assert.equal(win.boss, 0);
  assert.ok(win.loot >= 2);
  for (const s of [retry, restart]) {
    assert.equal(s.hp, 5);
    assert.equal(s.shield, 1);
    assert.equal(s.bossShield, 4);
    assert.ok(s.best > 0);
    assert.ok(Math.abs(s.z - 6) < 0.001);
    assert.equal(s.kills, 0);
    assert.equal(s.loot, 0);
  }
  assert.ok(rows.every((s) => s.assets === 1 && s.active === 1));
  if (restart.backend) {
    assert.equal(restart.audio.failures, 0);
    assert.ok(restart.audio.nonSilentFrames > 0);
  }
});
