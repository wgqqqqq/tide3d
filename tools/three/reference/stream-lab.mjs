import assert from 'node:assert/strict';
import { checkGame } from './game-check.mjs';

const driver = `
const read=()=>game.levels.gameplay().components.lab;
let seen='',draw;
const at=state=>s=>{
  if(s.state!==state||s.loading||s.solid!==(s.count===1)||s.current!==s.solid)return false;
  if(seen!==state){seen=state;draw=game.renderer.info.render.frame}
  return game.renderer.info.render.frame!==draw;
};
const stops=[
  ['preload',at('WEST PREFETCHED'),()=>tap('KeyN')],
  ['travel',at('ARCHON'),()=>tap('KeyB')],
  ['failed',at('LOAD FAILED'),()=>tap('KeyT')],
  ['trim',at('ACTIVE ONLY'),()=>tap('KeyD')],
  ['race',at('LATE RESULT DROPPED'),()=>tap('KeyX')],
  ['unload',at('UNLOADED'),()=>tap('KeyN')],
  ['reload',at('WASP')],
];
`;
export const result = await checkGame(
  'stream-lab',
  driver,
  ['preload', 'travel', 'failed', 'trim', 'race', 'unload', 'reload'],
  (rows) => {
    assert.deepEqual(
      rows.map((r) => r.dock),
      ['east', 'west', 'west', 'west', 'west', 'none', 'east'],
    );
    assert.deepEqual(
      rows.map((r) => r.decodes),
      [2, 2, 3, 3, 4, 4, 5],
    );
    assert.deepEqual(
      rows.map((r) => r.sources),
      [1, 1, 1, 1, 1, 1, 2],
    );
    assert.deepEqual(
      rows.map((r) => r.ready),
      [3, 3, 3, 2, 2, 0, 2],
    );
    assert.match(rows[2].error, /TIDE_SCENE_ASSET.*Missing/);
    assert.equal(rows[4].stale, 1);
    assert.equal(rows[5].bytes, 0);
    for (const r of rows) {
      assert.equal(r.count, r.dock === 'none' ? 0 : 1);
      assert.equal(r.pinned, r.count * 2);
      assert.equal(r.current, r.count === 1);
    }
  },
);
