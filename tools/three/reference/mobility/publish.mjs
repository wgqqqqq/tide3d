import { join, resolve } from 'node:path';
import { mkdirSync, readFileSync, writeFileSync, copyFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { runtimeFiles, names, out, hosts, upstream, publish } from './build.mjs';

const dir = resolve(process.argv[2] || join(out, 'site'));
const read = (...parts) => JSON.parse(readFileSync(join(out, ...parts), 'utf8'));
const report = read('summary.json');
for (const game of Object.keys(names)) {
  const ids = {};
  for (const pure of [false, true]) {
    ids[pure] = await publish(game, pure, join(dir, game, pure ? 'three' : 'tide'));
  }
  const item = report[game];
  item.name = names[game];
  item.steps = {};
  for (const host of hosts) {
    const result = read(game, host, 'result.json');
    const expected = item.runs[host];
    assert.ok(result.complete && result.host === host && result.game === game);
    assert.deepEqual(result.runtime, runtimeFiles(host));
    assert.deepEqual(expected.runtime, result.runtime);
    assert.equal(result.playable, ids[upstream(host)], 'Rerun games before publishing');
    assert.equal(result.playable, expected.playable);
    assert.equal(result.buildId, expected.probe, 'Rerun verify.mjs');
    const folder = join(dir, 'shots', game, host);
    mkdirSync(folder, { recursive: true });
    for (const tag of Object.keys(item.images['three-web'].rows)) {
      const state = result.states[tag];
      const step = state.trial.ticks ?? state.trial.tick;
      if (host === 'three') item.steps[tag] = step;
      assert.equal(item.steps[tag], step);
      copyFileSync(join(out, game, host, tag + '.png'), join(folder, tag + '.png'));
    }
  }
}
const template = readFileSync(join(import.meta.dirname, 'index.html'), 'utf8');
const html = template.replace(/\/\*REPORT\*\/\s*\[\]/, () =>
  JSON.stringify(report).replaceAll('<', '\\u003c'),
);
assert.notEqual(html, template);
writeFileSync(join(dir, 'index.html'), html);
console.log('Serve', dir);
