import { readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
const root = resolve(process.env.TIDE_JS_OUT || 'target/campus');
const read = (f) => readFile(join(root, f));
const data = {};
for (const [host, dir] of [
  ['tide', '.'],
  ['r180', 'r180'],
  ['r188', 'r188'],
]) {
  const { cases } = JSON.parse(await read(join(dir, 'manifest.json')));
  data[host] = {};
  for (const { name, sha256 } of cases) {
    const file = await read(join(dir, name + '.js'));
    assert.equal(createHash('sha256').update(file).digest('hex'), sha256);
    data[host][name] = file.toString('base64');
  }
}
data.backend = (await read('backend.js')).toString('base64');
data.wasm = (await read('backend_bg.wasm')).toString('base64');
const licenses = await Promise.all(['THREE-LICENSE.txt', 'r180/LICENSE'].map(read));
const template = await readFile(new URL('play.html', import.meta.url), 'utf8');
await writeFile(
  join(root, 'play.html'),
  template
    .replace('__ENGINES__', () => JSON.stringify(data))
    .replace(
      '<!--LICENSES-->',
      () =>
        '<pre hidden>' +
        licenses.join('\n').replaceAll('&', '&amp;').replaceAll('<', '&lt;') +
        '</pre>',
    ),
);
