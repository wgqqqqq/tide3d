import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { difference, png } from '../compare/frame-metrics.mjs';

const root = resolve(process.env.TIDE_JS_OUT || 'target/campus');
const read = (f) => readFile(join(root, f));
const json = async (f) => JSON.parse(await read(f));
const sha = (b) => createHash('sha256').update(b).digest('hex');
const source = await json('source.json');
const { width, height, warmup, frames, cases, revision } = await json('manifest.json');
assert.deepEqual(cases, source.tide);
assert.deepEqual([width, height, warmup, frames], [640, 400, 6, 36]);
assert.deepEqual(
  cases.map((c) => c.name),
  ['avenue', 'rain', 'aerial'],
);
assert.equal(source.hash, sha(JSON.stringify(source.sources)));
for (const [file, meta] of Object.entries(source.sources))
  assert.equal(
    meta.hash,
    sha(await readFile(new URL(file, import.meta.url))),
    file + ' changed after packaging',
  );
const lines = Object.values(source.sources).reduce((sum, s) => sum + s.lines, 0);
const rows = {},
  images = {};
const modes = ['r180', 'r188', 'web', 'macos', 'ios', 'android'];
function median(values) {
  const sorted = values.toSorted((a, b) => a - b);
  return (sorted[14] + sorted[15]) / 2;
}
for (const { name, sha256 } of cases) {
  const raw = {};
  rows[name] = {};
  images[name] = {};
  for (const host of modes) {
    const gl = host.startsWith('r');
    const base = gl ? host + '/results/web/' : 'results/' + host + '/';
    const stem = base + name;
    const run = await json(stem + '.json');
    const manifest = gl ? await json(host + '/manifest.json') : null;
    if (gl) {
      assert.equal(manifest.revision, host);
      assert.equal(manifest.source.hash, source.hash);
      assert.deepEqual(run.population, {
        trees: 10581,
        lamps: 764,
        people: 186,
        traffic: 46,
        parked: 216,
      });
    }
    const expected = gl ? manifest.cases.find((c) => c.name === name).sha256 : sha256;
    assert.equal(sha(await read((gl ? host + '/' : '') + name + '.js')), expected);
    assert.equal(run.sha256 ?? run.bundleSHA256, expected, stem);
    if (run.bundleSHA256) assert.equal(run.bundleSHA256, expected);
    assert.deepEqual(
      [
        run.name,
        run.width,
        run.height,
        run.warmup,
        run.frames,
        run.cpu.length,
        run.completion.length,
      ],
      [name, width, height, warmup, frames, 30, 30],
    );
    assert(
      run.cpu.every(
        (ms, i) => ms >= 0 && Number.isFinite(run.completion[i]) && run.completion[i] >= ms,
      ),
    );
    assert(run.draws > 0);
    assert(Math.abs(median(run.cpu) - run.median) < 0.00001);
    raw[host] = await Promise.all(['-5', ''].map((s) => read(stem + s + '.rgba')));
    assert(difference(...raw[host]).changed > 100);
    for (const bytes of raw[host]) assert.equal(bytes.length, width * height * 4);
    images[name][host] = raw[host].map(
      (b) => 'data:image/png;base64,' + png(b, width, height).toString('base64'),
    );
    const compare = (ref) => raw[host].map((b, i) => difference(raw[ref][i], b));
    rows[name][host] = {
      ...run,
      waitMedian: median(run.completion),
      waitP95: run.completion.toSorted((a, b) => a - b)[28],
      r180: compare('r180'),
    };
  }
  for (const host of modes) {
    const r = rows[name][host];
    r.r188 = raw[host].map((b, i) => difference(raw.r188[i], b));
    r.mac = raw[host].map((b, i) => difference(raw.macos[i], b));
    if (!host.startsWith('r')) {
      assert.equal(r.instances, rows[name].macos.instances);
      assert(r.mac.every((d) => d.mae < 10));
    }
    console.log(
      name,
      host,
      ...[r.median, r.p95, r.waitMedian, r.waitP95, r.r180[1].mae, r.r188[1].mae, r.mac[1].mae].map(
        (n) => n.toFixed(3),
      ),
      r.instances,
      r.path,
      r.dispatches,
    );
  }
}
const fog = await json('fog.json');
assert.equal(fog.source, source.hash);
const report = { source, lines, revision, rows, fog };
await writeFile(join(root, 'summary.json'), JSON.stringify(report, null, 2) + '\n');
const html = await readFile(new URL('report.html', import.meta.url), 'utf8');
const embed = (o) => JSON.stringify(o).replaceAll('<', '\\u003c');
await writeFile(
  join(root, 'report.html'),
  html.replace('__MEASUREMENT__', () => embed(report)).replace('__CAPTURES__', () => embed(images)),
);
