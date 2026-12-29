import assert from 'node:assert/strict';
import { checkGame } from './game-check.mjs';
const driver = `
const read=()=>({...game.levels.gameplay().components.cart,
 audio:globalThis.__tideHost.soundStatus?.(),
 maps:game.renderer.info.tide.surfaceBatches});
const stops=[
 ['start',s=>s.grounded,()=>pressKey('ArrowRight',true)],
 ['climb',s=>s.zone==='RAMP'&&s.height>=.55,()=>tap('Space')],
 ['jump',s=>s.zone==='AIR'&&s.y-s.height>1],
 ['land',s=>s.zone==='RAMP'&&s.grounded],
 ['arrive',s=>s.trips===1,()=>{pressKey('ArrowRight',false);pressKey('ArrowLeft',true)}],
 ['descend',s=>s.zone==='RAMP'&&s.height<1.4],
 ['return',s=>s.trips===2,()=>pressKey('ArrowLeft',false)],
 ['park',s=>s.trips===2&&game.tick-last>=32]
];
`;
const tags = 'start climb jump land arrive descend return park'.split(' ');
await checkGame('ramp-yard', driver, tags, (rows) => {
  for (const i of [1, 3, 5]) {
    assert.ok(Math.abs(rows[i].nx + 1 / Math.sqrt(10)) < 0.00001);
    assert.ok(Math.abs(rows[i].height + 0.5 - rows[i].y) < 0.002);
  }
  assert.ok(rows[0].maps > 0);
  assert.equal(rows[4].height, 2);
  const end = rows.at(-1);
  assert.ok(Math.abs(end.height) < 1e-6);
  assert.equal(end.pulses, 2);
  if (end.backend) {
    assert.equal(end.audio.failures, 0);
    assert.ok(end.audio.nonSilentFrames > 0);
  }
});
