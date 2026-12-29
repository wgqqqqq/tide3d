// Prepare normal playable bundles and a self-contained comparison of the recorded frames.
import {
  readFileSync as read,
  writeFileSync as write,
  mkdirSync,
  copyFileSync as copy,
} from 'node:fs';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';
import { root, publish } from './compiler.mjs';
const report = resolve(process.env.RELAY_OUT || 'target/relay');
const target = resolve(process.argv[2] || join(report, 'site'));
const json = (...parts) => JSON.parse(read(join(report, ...parts)));
const trials = json('summary.json');
const data = [];
for (const { id, sha, checks, light, comparison } of trials) {
  assert.match(id, /^(one|two|three)$/);
  assert.ok(Object.values(checks).every(Boolean), 'Verify both hosts before publishing');
  const dir = join(target, id);
  const entry = join(root, id + '.ts');
  assert.equal(await publish(entry, dir), sha, 'Game changed since verification');
  copy(entry, join(dir, 'source.txt'));
  const states = {};
  for (const host of ['web', 'metal']) {
    const record = json(id, host, 'result.json');
    assert.equal(record.playable, sha);
    for (const [phase, part] of Object.entries(record.parts)) {
      mkdirSync(join(dir, host, phase), { recursive: true });
      for (const [tag, s] of Object.entries(part.states)) {
        const key = phase + '/' + tag;
        assert.ok(comparison[key]);
        states[key] ??= {};
        states[key][host] = { ...s.trial, tick: s.tick };
        copy(join(report, id, host, key + '.png'), join(dir, host, key + '.png'));
      }
    }
  }
  data.push({ id, states, light, comparison });
}
assert.equal(data.length, 3);
const html = read(new URL('./index.html', import.meta.url), 'utf8');
write(
  join(target, 'index.html'),
  html.replace(/\/\*REPORT\*\/\s*\[\]/, () => JSON.stringify(data).replaceAll('<', '\\u003c')),
);
console.log('Serve', target);
