import assert from 'node:assert/strict';
import { checkGame } from './game-check.mjs';

const driver = `
const read = () => game.levels.gameplay().components.lab;
const stops = [
  ['run',s=>s.ready&&s.state==='run',()=>tap('Space')],
  ['layer',s=>s.state==='layer'&&s.progress>.34&&s.arm>5],
  ['swing',s=>s.state==='layer'&&s.progress>.82],
  ['return',s=>s.state==='run'&&s.arm<.1,()=>tap('KeyE')],
  ['detach',s=>s.ready&&!s.equipped,()=>tap('KeyE')],
  ['attach',s=>s.equipped,()=>tap('Space')],
  ['repeat',s=>s.state==='layer'&&s.progress>.34,()=>tap('KeyF')],
  ['full',s=>s.state==='full'&&s.progress>.33&&s.leg>5,()=>tap('KeyC')],
  ['idle',s=>s.state==='idle'&&s.progress>.12,()=>tap('KeyC')],
  ['resume',s=>s.state==='run'&&s.progress>.2]
];
`;
const tags = 'run layer swing return detach attach repeat full idle resume'.split(' ');
export const result = await checkGame('motion-lab', driver, tags, (rows) => {
  for (const s of rows) {
    assert.equal(s.equipped, s.capture !== 'detach');
    if (s.equipped) assert.ok(s.gap < 1e-5, s.capture + ' grip gap ' + s.gap);
    else assert.ok(s.gap > 0.2);
    if (s.state !== 'full') assert.ok(s.leg < 0.1, s.capture + ' leg delta ' + s.leg);
  }
  const [, layer, swing, after, , , repeat, full, idle, resume] = rows;
  assert.ok(Math.hypot(swing.x - layer.x, swing.y - layer.y, swing.z - layer.z) > 0.01);
  assert.equal(layer.base, 'run');
  assert.equal(after.pulses, 1);
  assert.equal(repeat.pulses, 2);
  assert.equal(full.pulses, 3);
  assert.equal(idle.base, 'idle');
  assert.equal(resume.base, 'run');
});
