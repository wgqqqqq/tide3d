import assert from 'node:assert/strict';
import { checkGame } from './game-check.mjs';

const driver = `
const read=()=>{
 const state=game.levels.gameplay().components.lab;
 const info=game.renderer.info.tide;
 let suns=0,pools=0;
 game.scene.traverse(o=>{if(o.isDirectionalLight)suns++;if(o.isInstancedMesh)pools++;});
 return {...state,suns,pools,probe:info.environmentMap,pass:info.passDraws,
    shadowMap:game.renderer.shadowMap.enabled,attached:!!game.scene.environment};
};
const stops=[
 ['studio',s=>s.loaded&&s.probe==='equirectangular',()=>tap('KeyS')],
 ['flat',s=>!s.shadow,()=>tap('KeyE')],
 ['direct',s=>s.probe==='none',()=>{tap('KeyS');tap('KeyE');tap('KeyM')}],
 ['mono',s=>s.mono&&s.pass===1,()=>{tap('KeyM');tap('Space')}],
 ['burst',s=>s.count>=184&&!s.mono],
 ['stream',s=>s.count>0&&s.count<100,()=>tap('Space')],
 ['drained',s=>!s.count&&!s.rate,()=>tap('KeyR')],
 ['off',s=>!s.loaded,()=>tap('KeyR')],
 ['restored',s=>s.loaded&&s.probe==='equirectangular']
];
`;
const tags = 'studio flat direct mono burst stream drained off restored'.split(' ');
export const result = await checkGame('light-lab', driver, tags, (rows) => {
  const [studio, flat, direct, mono, burst, stream, drained, off, restored] = rows;
  for (const s of rows) {
    assert.equal(s.suns, s.loaded ? 1 : 0);
    assert.equal(s.pools, s.loaded ? 1 : 0);
    assert.equal(s.attached, s.loaded && s !== direct);
    assert.equal(s.pass, s.mono ? 1 : 0);
  }
  for (const s of [studio, burst, stream, drained, restored]) {
    assert.ok(s.shadowMap && s.shadow);
    assert.equal(s.probe, 'equirectangular');
  }
  assert.equal(flat.probe, 'equirectangular');
  assert.ok(!direct.shadow && mono.shadow);
  assert.equal(burst.rate, 60);
  assert.ok(stream.count >= 70 && stream.count <= 80);
  assert.equal(off.probe, 'none');
  assert.equal(restored.count, 0);
});
