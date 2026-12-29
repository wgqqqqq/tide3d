import assert from 'node:assert/strict';
import { checkGame } from './game-check.mjs';

// Inspect actual render targets and successful draw submissions, without
// including instrumentation in the distributed game.
const driver = `
const render=game.renderer.render.bind(game.renderer);
let pipeline=[];
game.renderer.render=function(root,camera){
  if(root===game.scene) pipeline=[];
  const frame=this.info.render.frame;
  const target=this.getRenderTarget();
  render(root,camera);
  if(this.info.render.frame!==frame){
    pipeline.push(target ? [target.width,target.height] : null);
  }
};
const read=()=>({
  ...game.levels.gameplay().components.lab,
  pipeline,
  pass:game.renderer.info.tide.passDraws
});
const stops=[
 ['sunset',s=>s.bloom&&s.pipeline.length===5,()=>tap('KeyB')],
 ['direct',s=>!s.bloom&&s.pipeline.length===1,()=>tap('KeyB')],
 ['again',s=>s.bloom&&s.pipeline.length===5,()=>tap('KeyF')],
 ['clear',s=>!s.fog,()=>tap('KeyF')],
 ['mist',s=>s.fog,()=>tap('KeyN')],
 ['night',s=>s.night,()=>tap('Space')],
 ['wide',s=>s.radius>2,()=>tap('KeyC')],
 ['side',s=>s.side,()=>{tap('KeyC');tap('Space');tap('KeyN')}],
 ['restore',s=>!s.side&&!s.night&&s.radius<2,()=>tap('KeyT')],
 ['filmic',s=>s.exposure===1,()=>tap('KeyT')],
 ['low',s=>s.exposure===0.55,()=>tap('KeyT')],
 ['high',s=>s.exposure===1.5,()=>tap('KeyT')],
 ['off',s=>s.exposure===null],
];
`;
const tags = 'sunset direct again clear mist night wide side restore filmic low high off'.split(
  ' ',
);
export const result = await checkGame('glow-lab', driver, tags, (rows) => {
  for (const state of rows) {
    const { capture, pass, pipeline } = state;
    const stops = { filmic: 1, low: 0.55, high: 1.5 };
    assert.equal(state.exposure, stops[capture] ?? null);
    assert.equal(state.gap, 0);
    assert.equal(state.bloom, capture !== 'direct');
    assert.equal(state.fog, capture !== 'clear');
    assert.equal(state.side, capture === 'side');
    assert.equal(state.night, ['night', 'wide', 'side'].includes(capture));
    if (!state.bloom) {
      assert.equal(pass, 0);
      assert.deepEqual(pipeline, [null]);
      continue;
    }
    const [w, h] = pipeline[0];
    assert.ok(w > 0 && h > 0);
    const q = [Math.ceil(w / 4), Math.ceil(h / 4)];
    assert.deepEqual(pipeline, [[w, h], q, q, q, null]);
    assert.equal(pass, 3); // one resolve quad and two crisp HUD overlays
  }
});
