import assert from 'node:assert/strict';
import { checkGame } from './game-check.mjs';
const driver = `
const read=()=>game.levels.gameplay().components.lab;
const fire=()=>tap('Space');
const cycleMode=()=>tap('KeyC');
const stops=[
 ['ready',s=>s.mode===0&&s.age<0,fire],
 ['mass',s=>s.age>=36],
 ['bounce',s=>s.age>=96&&s.shots[0].v[0]<0,cycleMode],
 ['filter',s=>s.mode===1&&s.age<0,fire],
 ['pass',s=>s.age>=72,cycleMode],
 ['bank',s=>s.mode===2&&s.age<0,fire],
 ['turn',s=>s.age>=49&&s.shots[0].v[2]>5],
 ['goal',s=>s.age>=82,()=>tap('KeyR')],
 ['reset',s=>s.age<0],
];
`;
const tags = 'ready mass bounce filter pass bank turn goal reset'.split(' ');
export const result = await checkGame('rigid-lab', driver, tags, (rows) => {
  const [, mass, bounce, , pass, , turn, goal, reset] = rows;
  const [fast, heavy, grip] = mass.shots;
  assert.equal(fast.v[0], 6);
  assert.equal(heavy.v[0], 3);
  assert.ok(Math.abs(2 * (heavy.p[0] + 4) - (fast.p[0] + 4)) < 0.001);
  assert.ok(Math.abs(grip.v[0]) < 0.001 && grip.p[0] < -2.4);
  assert.ok(Math.abs(bounce.shots[0].v[0] + 5.1) < 0.001);
  for (const i of [0, 2]) assert.ok(Math.abs(pass.shots[i].p[0] + 0.195) < 0.002);
  assert.ok(pass.shots[1].p[0] > 3);
  assert.ok(Math.abs(turn.shots[0].v[0]) < 0.002);
  assert.ok(Math.abs(goal.shots[0].p[2] - 2.1) < 0.01);
  assert.ok(Math.abs(goal.shots[0].p[0] + 0.452) < 0.01);
  assert.ok(reset.shots[0].p[0] === -4 && reset.shots[0].p[2] === -1.5);
});
