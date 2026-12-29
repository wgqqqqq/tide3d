// Package the two original Web games, evidence and local comparison.
import { readFileSync, writeFileSync, mkdirSync, copyFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { publish, out } from './harness.mjs';
import assert from 'node:assert/strict';

const folder = resolve(process.argv[2] || join(out, 'Web'));
const load = (f) => JSON.parse(readFileSync(join(out, f)));
const cost = load('cost.json');
const parity = load('parity.json');
const evidence = { cost, parity, runs: {} };
const picks = {
  hero: ['story', 'before'],
  cargo: ['story', 'before'],
  night: ['story', 'after'],
  late: ['story', 'after'],
  win: ['story', 'after'],
  loss: ['story', 'after'],
  repair: ['change', 'resume'],
  queue: ['change', 'finish'],
};
for (const [pure, name, hosts] of [
  [true, 'three', ['three', 'webkit']],
  [false, 'tide', ['web', 'metal']],
]) {
  const hash = await publish(pure, 'v2', join(folder, name));
  for (const host of hosts) {
    const root = 'v2/' + host;
    const data = Object.fromEntries(
      ['story', 'change'].map((s) => [s, load(root + '/' + s + '/result.json').parts]),
    );
    const track = (evidence.runs[host] = { frames: {}, heat: [], hash });
    const shots = join(folder, 'shots', host);
    mkdirSync(shots, { recursive: true });
    for (const [tag, [suite, part]] of Object.entries(picks)) {
      const snap = data[suite].find((s) => s.part === part);
      assert.equal(snap.playable, hash);
      const { heat, tick, stock, cargo, reserved } = snap.states[tag].trial;
      track.frames[tag] = {
        heat: Math.round(heat),
        time: Math.floor(tick / 60),
        stock,
        cargo,
        reserved,
      };
      copyFileSync(join(out, root, suite, part, tag + '.png'), join(shots, tag + '.png'));
    }
    for (const part of data.story) {
      for (const [name, state] of Object.entries(part.states)) {
        for (const s of [...state.history, state.trial])
          track.heat.push([s.tick, Number(s.heat.toFixed(2))]);
        if (name === 'win') break;
      }
    }
  }
}
const template = readFileSync(join(import.meta.dirname, 'index.html'), 'utf8');
const placeholder = /\/\*POLAR_EVIDENCE\*\/\s*null/;
assert.match(template, placeholder);
writeFileSync(join(folder, 'index.html'), template.replace(placeholder, () => JSON.stringify(evidence)));
console.log('Web:', folder);
