// Combine independent trusted entry bundles, keeping game code on this machine.
import { createHash } from 'node:crypto';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';

const [destination, ...inputs] = process.argv.slice(2);
assert(destination && inputs.length, 'Expected new-directory name=path [other=path ...]');
const cases = [];
const labels = new Set();
let license;
const format = { width: 640, height: 400, frames: 36, warmup: 6 };
for (const item of inputs) {
  const [, name, dir] = /^([a-z0-9_-]+)=(.+)$/i.exec(item) ?? [];
  assert(name && !labels.has(name.toLowerCase()), 'Invalid or duplicate scene label');
  labels.add(name.toLowerCase());
  const input = resolve(dir);
  const manifest = JSON.parse(await readFile(join(input, 'manifest.json'), 'utf8'));
  for (const [key, value] of Object.entries(format)) assert.equal(manifest[key], value);
  assert(!manifest.game && manifest.cases.length === 1 && manifest.cases[0].name === 'entry');
  const script = await readFile(join(input, 'entry.js'));
  const sha256 = createHash('sha256').update(script).digest('hex');
  assert.equal(manifest.cases[0].sha256, sha256, 'Bundle changed since preparation');
  const text = await readFile(join(input, 'THREE-LICENSE.txt'), 'utf8');
  license ??= text;
  assert.equal(text, license, 'Different licenses require separate packages');
  cases.push({ name, sha256, script });
}
// Never mix bundles into an existing tree or overwrite the user's sources.
await mkdir(destination);
for (const c of cases) await writeFile(join(destination, c.name + '.js'), c.script);
await writeFile(join(destination, 'THREE-LICENSE.txt'), license);
const manifest = {
  ...format,
  cases: cases.map(({ name, sha256 }) => ({ name, sha256 })),
};
await writeFile(join(destination, 'manifest.json'), JSON.stringify(manifest, null, 2));
console.log(JSON.stringify(manifest));
