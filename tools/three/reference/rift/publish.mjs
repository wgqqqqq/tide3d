import {
  mkdirSync,
  readFileSync as read,
  writeFileSync as write,
  copyFileSync as copy,
} from 'node:fs';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';
import { publish, out } from './build.mjs';

const folder = resolve(process.argv[2] || join(out, 'site'));
const readJSON = (path) => JSON.parse(read(path));
const trial = readJSON(join(import.meta.dirname, 'record.json'));
const summary = readJSON(join(out, 'summary.json'));
assert.deepEqual(
  summary.map((pair) => [pair.web, pair.desktop]),
  [
    ['three', 'webkit'],
    ['web', 'metal'],
  ],
);
for (const pair of summary) {
  for (const field of ['failed', 'mismatch', 'extras'])
    assert.deepEqual(pair[field], [], pair.web + ' ' + field);
}
const games = [];
for (const pair of summary) {
  const pure = pair.web === 'three',
    slug = pure ? 'three' : 'tide';
  const meta = trial[slug];
  const buildId = await publish(pure, join(folder, slug));
  assert.equal(pair.playable, buildId);
  const hosts = [];
  for (const name of [pair.web, pair.desktop]) {
    const dir = join(out, name);
    const report = readJSON(join(dir, 'result.json'));
    assert.equal(report.playable, buildId);
    assert.ok(report.complete);
    const views = {};
    for (const [phase, { states }] of Object.entries(report.parts)) {
      mkdirSync(join(folder, 'shots', name, phase), { recursive: true });
      for (const [tag, { trial: s }] of Object.entries(states)) {
        const key = phase + '/' + tag;
        const { phase: status, tick, hp, cores, score } = s;
        views[key] = { phase: status, tick, hp, cores, score };
        copy(join(dir, key + '.png'), join(folder, 'shots', name, key + '.png'));
      }
    }
    const api = {
      three: 'WebGL 2',
      web: 'WebGPU',
      webkit: 'WKWebView · WebGL 2',
      metal: 'QuickJS · Metal',
    }[name];
    hosts.push({ name, api, views });
  }
  games.push({
    slug,
    title: meta.title,
    seconds: meta.seconds,
    runs: meta.attempts,
    lines: meta.formatted,
    hosts,
  });
}
assert.equal(games.length, 2);
const template = read(new URL('./index.html', import.meta.url), 'utf8');
const html = template.replace(/\/\*REPORT\*\/\s*\[\]/, () =>
  JSON.stringify(games).replaceAll('<', '\\u003c'),
);
assert.notEqual(html, template);
write(join(folder, 'index.html'), html);
console.log(folder);
