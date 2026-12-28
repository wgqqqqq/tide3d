// Build one portable report. A stale or incomplete run must not look like a pass.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const root = resolve(process.env.TIDE_JS_OUT || 'target/three-native');
const json = async (file) => JSON.parse(await readFile(file, 'utf8'));
const manifest = await json(join(root, 'manifest.json'));
const { width, height, frames, warmup, cases } = manifest;
const hosts = ['macos', 'web', 'ios', 'android'];
assert(cases.length && new Set(cases.map((item) => item.name)).size === cases.length);

async function image(file) {
  const data = await readFile(file);
  assert.equal(data.toString('hex', 0, 8), '89504e470d0a1a0a', file);
  assert.deepEqual([data.readUInt32BE(16), data.readUInt32BE(20)], [width, height], file);
  return 'data:image/png;base64,' + data.toString('base64');
}

for (const scene of cases) {
  assert.match(scene.name, /^[\w-]+$/);
  assert.match(scene.sha256, /^[a-f0-9]{64}$/);
  scene.results = {};
  for (const host of hosts) {
    const path = join(root, 'results', host, scene.name);
    const run = await json(path + '.json');
    assert.equal(run.sha256 ?? run.bundleSHA256, scene.sha256, 'Stale bundle at ' + path);
    if (run.bundleSHA256) assert.equal(run.bundleSHA256, scene.sha256, path);
    for (const key of ['median', 'p95', 'mae', 'mae5', 'draws', 'instances'])
      assert(Number.isFinite(run[key]) && run[key] >= 0, path + ' invalid ' + key);
    assert(run.p95 >= run.median && run.draws > 0 && run.instances > 0 && run.backend, path);
    assert.equal(run.name, scene.name, path);
    assert.deepEqual(
      [run.width, run.height, run.frames, run.warmup],
      [width, height, frames, warmup],
      path,
    );
    assert.equal(run.cpu.length, frames - warmup, path);
    scene.results[host] = {
      ...run,
      early: await image(path + '-5.png'),
      late: await image(path + '.png'),
    };
  }
}

const template = await readFile(new URL('./report.html', import.meta.url), 'utf8');
const output = join(root, 'report.html');
await writeFile(
  output,
  template.replace('__TIDE_DATA__', () =>
    JSON.stringify({ ...manifest, hosts }).replaceAll('<', '\\u003c'),
  ),
);
console.log('Matched ' + cases.length * hosts.length + ' runs. Open ' + output);
