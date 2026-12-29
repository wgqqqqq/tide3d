import assert from 'node:assert/strict';
import { checkGame } from './game-check.mjs';

const driver = `
const read=()=>game.levels.gameplay().components.lab;
const stops=[
 ['edge',s=>s.ready&&s.mode===1,()=>tap('KeyC')],
 ['short',s=>s.ready&&s.cameraMode,()=>tap('Space')],
 ['wide',s=>s.ready&&s.mode===2,()=>tap('KeyC')],
 ['pass',s=>s.ready&&!s.cameraMode,()=>tap('Space')],
 ['shut',s=>s.ready&&s.mode===0,()=>tap('Space')],
 ['again',s=>s.ready&&s.mode===1,()=>tap('KeyE')],
 ['small',s=>s.ready&&s.radius<.4,()=>tap('KeyE')],
 ['reset',s=>s.ready&&s.radius>.8]
];
`;
const tags = 'edge short wide pass shut again small reset'.split(' ');
const close = (actual, expected) =>
  assert.ok(Math.abs(actual - expected) < 0.002, actual + ' vs ' + expected);
export const result = await checkGame('clearance-lab', driver, tags, (rows) => {
  const [edge, short, wide, pass, shut, again, small, reset] = rows;
  // At the edge the center ray misses. The sphere touches a rounded
  // corner, not the face of an oversized bounding box.
  for (const s of [edge, short, again, reset]) {
    close(s.ray, 10);
    close(s.travel, 4.6 - Math.sqrt(0.84 ** 2 - 0.5 ** 2));
    close(s.contactX, -0.4);
    close(Math.abs(s.contactZ), 0.5);
    assert.ok(s.occluded);
  }
  close(short.arm, 4.6 - Math.sqrt(0.7 ** 2 - 0.5 ** 2) - 0.2 / Math.hypot(1, 0.044));
  for (const s of [wide, pass, small]) {
    close(s.ray, 10);
    close(s.travel, 10);
  }
  assert.equal(wide.occluded, false);
  close(wide.arm, 10);
  close(shut.ray, 4.6);
  close(shut.travel, 4.6 - 0.84);
  assert.equal(small.occluded, true);
});
