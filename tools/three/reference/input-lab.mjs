import assert from 'node:assert/strict';
import { checkGame } from './game-check.mjs';

// Exercise both host adapters. Native __blur() and Web dispatchEvent() simulate
// the host notification. Neither operation changes the OS window focus.
const driver = `
const read=()=>({...game.levels.gameplay().components.lab,panels:game.renderer.info.tide.overlayMeshes});
const send=globalThis.__tideHost.touch;
const hold=()=>{const b=read().pad;send(3,'start',b.x+b.width/2,b.y+b.height/2)};
const stops=[
 ['ready',s=>game.tick>=12&&s.pad&&s.panels===4,()=>pressKey('KeyW',true)],
 ['move',s=>s.z===-1,()=>{
   hold();
   send(1,'start',0.2,0.5);
   send(1,'move',0.35,0.5);
   send(2,'start',0.75,0.5);
   send(2,'move',0.86,0.44);
 }],
 ['pulse',s=>s.held&&s.yaw>0.1&&s.x>0,()=>{
   send(3,'move',0.07,0.3);
   send(2,'end',0.86,0.44);
   pressKey('KeyW',false);
 }],
 ['capture',s=>s.held&&s.x===1&&s.z===0,()=>{
   send(3,'cancel',0.07,0.3);
   send(1,'cancel',0.35,0.5);
 }],
 ['cancel',s=>!s.held&&!s.x&&s.cancels===1,()=>{
   hold();
   pressKey('Space',true);
   pressKey('KeyA',true);
 }],
 ['mixed',s=>s.held&&s.x===-1,()=>{
   send(2,'start',0.6,0.5);
   send(2,'move',0.8,0.5);
   if(native)globalThis.__blur();
   else globalThis.dispatchEvent(new Event('blur'));
 }],
 ['blur',s=>!s.held&&s.x===0&&s.cancels===2,()=>{
   pressKey('Space',false);pressKey('KeyA',false);
   send(2,'end',0.9,0.5);
   send(3,'end',0.1,0.2);
   hold();
 }],
 ['recover',s=>s.held&&s.presses===3,()=>send(3,'end',0.5,0.5)],
 ['release',s=>!s.held&&s.releases===3]
];
`;
const tags = 'ready move pulse capture cancel mixed blur recover release'.split(' ');
export const result = await checkGame('input-lab', driver, tags, (rows) => {
  const [ready, move, pulse, capture, cancel, mixed, blur, recover, release] = rows;
  for (const s of rows) {
    assert.equal(s.panels, 4);
    const [w, h] = s.size ?? [1280, 800];
    const { x, y, width, height } = s.pad;
    assert.ok(Math.abs((width * w) / (height * h) - 280 / 130) < 0.001);
    assert.ok(Math.abs((1 - x - width) * w - Math.min(w, h) * 0.04) < 0.01);
    assert.ok(Math.abs((1 - y - height) * h - Math.min(w, h) * 0.04) < 0.01);
  }
  assert.equal(ready.status, 'READY');
  assert.equal(move.presses, 0);
  assert.equal(pulse.presses, 1);
  assert.equal(capture.releases, 0);
  assert.equal(cancel.status, 'CANCELLED');
  assert.equal(mixed.presses, 2);
  assert.equal(blur.releases, 2);
  assert.equal(recover.cancels, 2);
  assert.equal(release.status, 'RELEASED');
  for (const s of rows.slice(2)) {
    assert.ok(Math.abs(s.yaw - 0.11) < 1e-5);
    assert.ok(Math.abs(s.pitch + 0.06) < 1e-5);
  }
});
