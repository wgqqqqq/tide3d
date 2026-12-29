import assert from 'node:assert/strict';
import { checkGame } from './game-check.mjs';

const driver = `
const read=()=>game.levels.gameplay().components.lab;
const stops=[
 ['near', s=>s.mode===0, ()=>tap('KeyC')],
 ['solar', s=>s.mode===1, ()=>tap('KeyC')],
 ['lunar', s=>s.mode===2, ()=>tap('Space')],
 ['far', s=>s.radius>5, ()=>tap('KeyE')],
 ['masked', s=>s.includeSensors, ()=>tap('KeyC')],
 ['all', s=>s.mode===0, ()=>tap('Space')],
 ['sensor', s=>s.radius<4, ()=>tap('KeyE')],
 ['reset', s=>!s.includeSensors],
];
`;
const tags = 'near solar lunar far masked all sensor reset'.split(' ');
export const result = await checkGame('overlap-lab', driver, tags, (rows) => {
  // Target 2 has an AABB within 3.06 m but its oriented box starts at 3.23 m.
  // The sensor is on layer 0. An enabled sensor must still pass the layer mask.
  assert.deepEqual(
    rows.map((s) => s.hits),
    ['0134', '01', '34', '345', '345', '0123456', '01346', '0134'],
  );
});
