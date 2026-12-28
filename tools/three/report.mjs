// Produce a standalone file for offline review, and the same file for serve.mjs.
import { readFile, writeFile, copyFile } from 'node:fs/promises';
import assert from 'node:assert/strict';

const root = 'target/three-examples/',
  out = 'target/three-results/';
const results = JSON.parse(await readFile(out + 'verification.json', 'utf8'));
const sources = JSON.parse(await readFile(root + 'sources.json', 'utf8'));
assert.equal(sources.revision, results.revision);
for (const [name, entry] of Object.entries(results.examples)) {
  assert.equal(sources.cases[name].moduleSHA256, entry.moduleSHA256);
  for (const side of ['three', 'tide']) {
    const data = await readFile(out + name + '-' + side + '.png');
    entry[side + 'Image'] = 'data:image/png;base64,' + data.toString('base64');
  }
}
const template = await readFile('tools/three/report.html', 'utf8');
const html = template.replace('__TIDE_DATA__', () =>
  JSON.stringify(results).replaceAll('<', '\\u003c'),
);
await writeFile(root + 'index.html', html);
await copyFile(out + 'verification.json', root + 'verification.json');
await copyFile('tools/three/README.md', root + 'README.md');
console.log('Open ' + root + 'index.html or run node tools/three/serve.mjs');
