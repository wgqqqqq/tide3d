import assert from 'node:assert/strict';
import { checkGame } from './game-check.mjs';
const driver = `
const read=()=>({paused,elapsed,maps:game.renderer.info.tide.surfaceBatches});
const stops=[
 ['lit',s=>s.elapsed>.9,()=>tap('Space')],
 ['paused',s=>s.paused],
 ['hold',s=>s.paused&&game.tick-last>=30,()=>tap('Space')],
 ['resumed',s=>!s.paused&&game.tick-last>=30]
];
`;
await checkGame('forge-lab', driver, ['lit', 'paused', 'hold', 'resumed'], (rows) => {
  assert.equal(rows[1].elapsed, rows[2].elapsed);
  assert.ok(rows[3].elapsed > rows[2].elapsed);
  assert.ok(rows[0].maps > 0);
});
