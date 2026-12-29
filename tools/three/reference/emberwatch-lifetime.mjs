// Native fixed-step regression. Only use public game actions and the v1 JSON
// storage boundary. Keep private test storage separate from actual user saves.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { bundleGame } from '../native/game-bundle.mjs';
const root = resolve('target/emberwatch-lifetime');
mkdirSync(root, { recursive: true });
const dir = mkdtempSync(join(root, 'run-'));
console.log(dir);
const { bundle, buildId } = await bundleGame('examples/emberwatch/main.ts');
const prelude = `
globalThis.__tideAgent=true;
globalThis.__tideStorage={getItem:()=>globalThis.slotText,setItem:(k,v)=>globalThis.slotText=v};
`;
const trace = `
;(()=>{
const game=globalThis.__tideGame;
const read=()=>game.levels.gameplay().components.run;
function tap(action) {
 game.input.set(action,true);game.step();game.input.set(action,false);game.step();
}
function save(){
 tap('save');return JSON.parse(globalThis.slotText);
}
const rows=[];
function record(pass) {
 const snapshot=save();
 const state=snapshot.data.state;
 const objects=snapshot.levels.glade['build:clearing'].buildings;
 const ids=new Set(objects.map(b=>b.id));
 const orphans=[...Object.keys(state.fenceHP||{}),...Object.keys(state.towerCD||{})].filter(k=>!ids.has(k));
 const r=read();
 rows.push({pass,wood:r.resources.wood,buildings:r.buildings.length,records:objects.length,orphans:orphans.length,hp:r.buildings[0]?.hp??null});
}
game.input.set('interact',true);
for(let i=0;i<39;i++)game.step();
game.input.set('interact',false);game.step();
record(0);
for(let i=1;i<=100;i++){
 tap('fence');tap('place');
 if(read().buildings[0]?.hp!==36)throw Error('Placement failed at '+i);
 tap('salvage');
 if([1,10,100].includes(i))record(i);
}
tap('load');record('reload');
tap('fence');tap('place');
const legacy=save();
const [stake]=legacy.levels.glade['build:clearing'].buildings;
delete stake.state;
const data=legacy.data;
data.state.fenceHP={[stake.id]:12,'clearing/1':30};
data.state.towerCD={'clearing/2':7};
delete data.campActive;
delete data.state.campActive;
globalThis.__tideReplayProbe={legacy,rows};
})();
`;
const restore = `
;(()=>{
 const game=globalThis.__tideGame;
 for(const action of ['load','save']){
   game.input.set(action,true);game.step();game.input.set(action,false);game.step();
 }
 const s=game.levels.gameplay().components.run;
 const state=JSON.parse(globalThis.slotText).data.state;
 globalThis.__tideReplayProbe={hp:s.buildings[0]?.hp, active:s.campActive, staleHP:!!state.fenceHP?.['clearing/1'],staleCD:!!state.towerCD?.['clearing/2']};
})();
`;
function run(script, slot) {
  const initial = 'globalThis.slotText=' + JSON.stringify(slot) + ';\n';
  writeFileSync(join(dir, 'bundle.js'), prelude + initial + bundle.toString() + '\n' + script);
  writeFileSync(join(dir, 'request.json'), '{"headless":true}');
  execFileSync('target/release/tide-agent', [dir], { stdio: 'inherit' });
  return JSON.parse(readFileSync(join(dir, 'result.json')));
}
const { rows, legacy } = run(trace, null);
const old = run(restore, JSON.stringify(legacy));
writeFileSync(join(dir, 'report.json'), JSON.stringify({ buildId, rows, old }, null, 2));
console.log(rows, old);
for (const row of rows)
  assert.deepEqual(row, {
    pass: row.pass,
    wood: 4,
    buildings: 0,
    records: 0,
    orphans: 0,
    hp: null,
  });
assert.deepEqual(old, { hp: 12, active: true, staleHP: false, staleCD: false });
console.log('Verified 100 cycles, reload and legacy import');
