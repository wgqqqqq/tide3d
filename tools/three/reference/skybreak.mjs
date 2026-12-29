import assert from 'node:assert/strict';
import { checkGame } from './game-check.mjs';

const driver = `
const read=()=>{const t=game.renderer.info.tide;
 return {...game.levels.gameplay().components.run,
     audio:globalThis.__tideHost.soundStatus?.(), skins:t.gpuSkins,maps:t.surfaceBatches,
     probe:t.environmentMap,pending:t.pendingSurfaceMaps,panels:t.overlayMeshes};
};
const touch=globalThis.__tideHost.touch;
let boarding=false,approach=false;
game.onTick(()=>{
 if(!boarding&&!approach)return;
 const {z}=game.levels.gameplay().components.run;
 if(boarding&&z<=-13.1){touch(4,'end',.15,.32);boarding=false}
 if(approach&&z<=-25.4){touch(9,'start',.69,.9);touch(9,'end',.69,.9);approach=false}
});
const stops=[
 ['start',s=>s.ready&&s.grounded&&!s.pending&&s.skins>0,()=>{
   touch(7,'start',.89,.90);
   touch(5,'start',.75,.25);touch(5,'move',.82,.25);
 }],
 ['lock',s=>s.clip==='Strike'&&s.yaw<-.3,()=>{touch(5,'cancel',.82,.25);tap('KeyE')}],
 ['first',s=>s.kills===1&&s.yaw===0,()=>{boarding=true;touch(4,'start',.15,.63);touch(4,'move',.15,.32)}],
 ['ramp',s=>s.z<-1&&s.grounded],
 ['ferry',s=>s.riding&&s.ferry>.33],
 ['dock',s=>s.ferry===1&&s.riding,()=>{approach=true;pressKey('KeyW',true)}],
 ['jump',s=>!s.grounded&&s.y>3.4],
 ['gate',s=>s.kills===3&&s.grounded&&s.z<-28.4,()=>touch(7,'end',.89,.90)],
 ['win',s=>s.outcome==='CLEARED',()=>{pressKey('KeyW',false);tap('KeyR')}],
 ['retry',s=>!s.outcome&&s.ready&&s.grounded&&!s.kills,()=>pressKey('KeyA',true)],
 ['fall',s=>s.outcome==='FELL',()=>{pressKey('KeyA',false);touch(8,'start',.5,.53);touch(8,'end',.5,.53)}],
 ['restart',s=>!s.outcome&&s.ready&&s.grounded&&s.clip==='Idle']
];
`;
const tags = 'start lock first ramp ferry dock jump gate win retry fall restart'.split(' ');
await checkGame('skybreak', driver, tags, (rows) => {
  const [start, , , , ride, dock, jump, , , retry, , end] = rows;
  assert.equal(start.probe, 'equirectangular');
  assert.ok(start.maps > 0);
  assert.equal(rows[3].clip, 'Run');
  assert.equal(rows[8].outcome, 'CLEARED');
  assert.ok(ride.z - dock.z > 1.5);
  assert.equal(jump.clip, 'Jump');
  for (const s of [retry, end]) {
    assert.equal(s.hp, 5);
    assert.ok(s.best > 0);
    assert.ok(Math.abs(s.z - 6) < 0.001);
    assert.equal(s.kills, 0);
  }
  if (end.backend) {
    assert.equal(end.audio.failures, 0);
    assert.ok(end.audio.nonSilentFrames > 0);
  }
});
