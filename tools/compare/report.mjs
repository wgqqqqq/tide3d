// Standalone read-only review. Zero network dependencies, no new measurements.
import { readFile, writeFile } from 'node:fs/promises';
import { advanced } from './advanced.mjs';

const dir = 'target/compare/',
  raw = 'target/compare-results/';
const read = (file) => readFile(dir + file, 'utf8');
const report = JSON.parse(await read('results.json'));
if (!report || report.build !== JSON.parse(await read('manifest.json')).build)
  throw Error('Run cargo tide bench examples first.');
const native = process.argv.includes('--native')
  ? JSON.parse(await readFile(raw + 'native.json', 'utf8'))
  : null;
if (native && native.build !== report.build)
  throw Error('Re-run compare_native before including native results.');
const scenes = {};
for (const name of Object.keys(advanced)) {
  const s = report.scenes[name];
  const images = {};
  for (const { tick } of s.frames) {
    const key = tick === s.frames[0].tick ? name : name + '-' + tick;
    images[tick] = {};
    for (const side of ['js', 'rs', 'diff']) {
      images[tick][side] =
        'data:image/png;base64,' + (await readFile(raw + key + '-' + side + '.png', 'base64'));
    }
  }
  scenes[name] = {
    ...s,
    images,
    code: {
      upstream: await read(name + '.txt'),
      js: await read(name + '.js'),
      rs: await read(name + '.rs.txt'),
    },
  };
}
const data = JSON.stringify({
  ...report,
  native,
  scenes,
  license: await read('THREE-LICENSE.txt'),
  random: await readFile('examples/common/advanced.rs', 'utf8'),
}).replaceAll('<', '\\u003c');
const template = await readFile('examples/compare/report.html', 'utf8');
if (!template.includes('REPORT_DATA')) throw Error('Missing comparison data placeholder');
await writeFile(
  raw + 'advanced.html',
  template.replace('REPORT_DATA', () => data),
);
console.log('Offline comparison in ' + raw + 'advanced.html');
