import assert from 'node:assert/strict';
import { readFileSync as read } from 'node:fs';
import { join } from 'node:path';
import { source } from './build.mjs';

// Inputs are the author's normal instructions, expressed as elapsed race ticks.
export function route(pure) {
  const text = read(join(source(pure), 'README.md'), 'utf8');
  const m = text.match(/^WIN=\s*(\[.*\])\s*$/m);
  assert.ok(m, 'Missing WIN line');
  const presses = JSON.parse(m[1]);
  let prev = -2;
  for (const [time, key] of presses) {
    assert.ok(Number.isInteger(time) && time >= prev + 2 && time < 3600 && /^[ADE]+$/.test(key));
    prev = time;
  }
  return presses;
}
export function plan(presses) {
  const events = new Map(presses);
  // Prefer a checkpoint with a nonzero shield and cooldown, away from an input edge.
  const e = presses.find(([t, k]) => t >= 600 && t < 3000 && k.includes('E'));
  let checkpoint = e ? e[0] + 6 : 1620;
  while (
    events.has(checkpoint - 1) ||
    events.has(checkpoint) ||
    events.has(checkpoint - 2) ||
    [300, 1500, 2760].some((t) => t === checkpoint || t === checkpoint + 60)
  )
    checkpoint++;
  assert.ok(checkpoint < 3500);
  // One label can cover an arbitrary number of steps. Emit each key press once.
  const race = (from, to, tags, save = false) => {
    const cmds = [];
    for (let tick = from + 1; tick <= to; tick++) {
      const keys = save && tick === to ? 'P' : events.get(tick - 1) || '';
      const last = cmds.at(-1);
      if (last && !last[2] && last[1] === keys) last[0]++;
      else cmds.push([1, keys]);
      if (tags[tick]) cmds.at(-1).push(tags[tick]);
    }
    return cmds;
  };
  const playing = {
    300: 'first',
    1500: 'second',
    2760: 'third',
    3600: 'win',
    [checkpoint]: 'reference',
    [checkpoint + 60]: 'control',
  };
  const approach = [
    [0, '', 'hero'],
    [1, 'G', 'start'],
    [32, 'A', 'left'],
    [1, 'D'],
    [24, '', 'center'],
    [1, 'E', 'shield'],
    [5, ''],
    [1, 'E', 'again'],
    [3, ''],
    [1, 'G', 'pause'],
    [16, '', 'still'],
    [1, 'G', 'go'],
    [2, ''],
    [1, 'RGDEP', 'reset'],
    [1, ''],
    [1, 'G'],
    [3600, '', 'idle'],
    [1, 'R', 'retry'],
    [1, 'G'],
    ...race(0, 3600, playing),
    [1, 'R', 'after-win'],
    [1, 'G'],
    ...race(0, checkpoint, { [checkpoint - 1]: 'before', [checkpoint]: 'save' }, true),
    [12, '', 'later'],
  ];
  const finish = [
    [0, '', 'reload'],
    [8, '', 'wait'],
    [1, 'G', 'resume'],
    ...race(checkpoint, 3600, { [checkpoint + 60]: 'running', 3600: 'finish' }),
    [1, 'R', 'restart'],
  ];
  return {
    checkpoint,
    parts: {
      drive: approach,
      resume: finish,
      fresh: [
        [0, '', 'reload'],
        [1, 'G'],
        [12, '', 'next'],
      ],
    },
  };
}
