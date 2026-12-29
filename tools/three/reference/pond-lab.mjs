import assert from 'node:assert/strict';
import { checkGame } from './game-check.mjs';

const driver = `
const read=()=>game.levels.gameplay().components.lab;
const stops=[
 ['ready',s=>s.phase==='ready'&&game.tick>=12,()=>tap('KeyQ')],
 ['flight',s=>s.phase==='flying'&&game.tick-last>=12],
 ['iris',s=>s.bloom==='Iris',()=>tap('KeyE')],
 ['coral',s=>s.bloom==='Coral',()=>tap('KeyQ')],
 ['repeat',s=>s.bloom==='Iris'&&s.shots===3],
];`;
export const result = await checkGame(
  'pond-lab',
  driver,
  ['ready', 'flight', 'iris', 'coral', 'repeat'],
  (rows) => {
    const [ready, flight, iris, coral, repeat] = rows;
    assert.equal(ready.shots, 0);
    assert.equal(flight.target, 'Iris');
    for (const s of [iris, coral, repeat]) {
      assert.equal(s.phase, 'bloom');
      assert.equal(s.bloom, s.target);
      const wide = s === coral;
      const expected = wide ? 1.96 - Math.sqrt(0.9 ** 2 - 0.73 ** 2) : 4.13;
      assert.ok(Math.abs(s.distance - expected) < 0.002);
      assert.ok(Math.abs(s.contact[0] - (wide ? -0.09 : 2.3)) < 0.002);
      assert.ok(Math.abs(s.contact[2] - (wide ? 0.73 : 0)) < 0.002);
    }
    assert.equal(coral.shots, 2);
  },
);
