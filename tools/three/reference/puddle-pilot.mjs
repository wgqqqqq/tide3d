import assert from 'node:assert/strict';
import { checkGame } from './game-check.mjs';

// Replay from public inspector output. No game state or physics writes.
const driver = `
const read=()=>game.levels.gameplay().components.pilot;
let miss=false;
const stops=[
 ['start',s=>s.state==='ready'],
 ['air',s=>s.state==='flight'&&s.age>=22],
 ...Array.from({length:7},(_,i)=>['pad'+(i+1),s=>s.state==='land'&&s.stage===i+1]),
 ['won',s=>s.state==='won',()=>{miss=true;tap('Space')}],
 ['reset',s=>s.state==='ready'],
 ...[2,1,0].map(n=>['miss'+(3-n),s=>s.state==='splash'&&s.lives===n]),
 ['lost',s=>s.state==='lost',()=>tap('KeyR')],
 ['restarted',s=>s.state==='ready']
];
game.onTick(()=>{
 const s=read();
 const aim=s.state==='ready'||s.state==='aim';
 const x=miss?-5:[0,2,-4,-1,4,2,-4][s.stage];
 const r=miss?5:[5,4,6,4,6,5,4][s.stage];
 pressKey('ArrowLeft',aim&&s.dx>x+.05);
 pressKey('ArrowRight',aim&&s.dx<x-.05);
 pressKey('ArrowDown',aim&&s.range>r+.05);
 pressKey('ArrowUp',aim&&s.range<r-.05);
 if(aim&&s.clock===59&&check<15)tap('Space');
});
`;
const tags =
  'start air pad1 pad2 pad3 pad4 pad5 pad6 pad7 won reset miss1 miss2 miss3 lost restarted'.split(
    ' ',
  );
await checkGame('puddle-pilot', driver, tags, (rows) => {
  const won = rows[9];
  assert.deepEqual([won.score, won.streak, won.lives], [1575, 7, 3]);
  assert.equal(rows[14].lives, 0);
  for (const i of [10, 15])
    assert.deepEqual([rows[i].score, rows[i].lives, rows[i].stage], [0, 3, 0]);
});
