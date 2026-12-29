// Run after capture, outside measurement windows.
import {
  readFileSync as read,
  writeFileSync as write,
  readdirSync,
  mkdirSync,
  existsSync,
  copyFileSync,
} from 'node:fs';
import { resolve, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { frameDiff } from '../capture-run.mjs';
import { launch } from '../../../compare/browser.mjs';
import { hosts } from './build.mjs';
const root = resolve(process.env.FREIGHT_OUT || 'target/freight');
const out = resolve(process.env.FREIGHT_REPORT || join(root, 'report'));
const voyageRound = process.argv[2] || '1';
const report = { voyage: {}, load: [], soak: [], capacity: {} };
const numeric = (path) =>
  readdirSync(path)
    .filter((k) => /^\d+$/.test(k))
    .sort((a, b) => a - b);
const copy = (file, rel) => {
  const to = join(out, rel);
  mkdirSync(dirname(to), { recursive: true });
  copyFileSync(file, to);
  return rel;
};
const browser = await launch();
try {
  const page = await browser.newPage();
  async function compare(dir, tag, source, other, rel) {
    const file = join(dir, tag + '.png');
    const vsGL = await frameDiff(page, join(source, tag + '.png'), file);
    const vsWeb =
      other && existsSync(join(other, tag + '.png'))
        ? await frameDiff(page, join(other, tag + '.png'), file)
        : null;
    return { src: copy(file, rel + '/' + tag + '.png'), vsGL, vsWeb };
  }
  function aligned(a, b) {
    assert.equal(a.tick, b.tick);
    assert.deepEqual(a.shipping, b.shipping);
    for (const [i, x] of a.eye.entries()) assert.ok(Math.abs(x - b.eye[i]) < 0.0001);
    const { z, ...info } = a.harbor;
    const { z: ref, ...expected } = b.harbor;
    assert.ok(Math.abs(z - ref) < 0.0001);
    assert.deepEqual(info, expected);
  }
  const get = (dir) => JSON.parse(read(join(dir, 'result.json')));
  const qa = join(root, 'voyage', '48', voyageRound);
  const qaBase = get(join(qa, 'vanilla'));
  for (const host of hosts) {
    const dir = join(qa, host);
    const data = get(dir);
    const views = {};
    for (const tag of Object.keys(qaBase.states)) {
      aligned(data.states[tag], qaBase.states[tag]);
      views[tag] = await compare(dir, tag, join(qa, 'vanilla'), join(qa, 'web'), 'views/' + host);
    }
    report.voyage[host] = { ...data, views };
    console.log(
      host,
      'voyage',
      Object.values(views)
        .map((f) => f.vsGL.mae)
        .join(' '),
    );
  }
  for (const mode of ['load', 'soak']) {
    const load = join(root, mode);
    if (!existsSync(load)) continue;
    for (const n of numeric(load)) {
      const base = join(load, n, '1');
      const standard = join(base, 'vanilla');
      const reference = get(standard).states.hero;
      for (const round of numeric(join(load, n))) {
        for (const host of hosts) {
          const dir = join(load, n, round, host);
          if (!existsSync(join(dir, 'result.json'))) continue;
          const { metrics, count, states, backend, buildId } = get(dir);
          assert.equal(count, +n);
          const frames = states.hero.frames;
          assert.equal(frames.length, mode === 'load' ? 180 : 1800);
          const rel = 'samples/' + mode + '/' + n + '/' + round + '/' + host;
          aligned(states.hero, reference);
          for (const [index, row] of states.hero.frames.entries())
            assert.deepEqual(row.slice(3), reference.frames[index].slice(3));
          const view = await compare(dir, 'hero', standard, join(base, 'web'), rel);
          const quality = view.vsGL.mae <= 2;
          report[mode].push({
            mode,
            over25: frames.filter((f) => f[0] > 25).length,
            host,
            count,
            round,
            buildId,
            backend,
            ...metrics,
            ...view,
            quality,
            raw: copy(join(dir, 'result.json'), rel + '/result.json'),
          });
          console.log(host, n, round, metrics.fps, metrics.pass, view.vsGL.mae, view.vsWeb?.mae);
        }
      }
    }
  }
  for (const host of hosts) {
    const rows = report.load.filter((x) => x.host === host);
    const counts = [...new Set(rows.map((x) => x.count))];
    const clean = counts.filter((n) => {
      const attempts = rows.filter((x) => x.count === n);
      return attempts.length >= 2 && attempts.every((x) => x.quality && x.pass);
    });
    const top = clean.at(-1) ?? null;
    report.capacity[host] = {
      top,
      timingOnly:
        counts
          .filter((n) => {
            const attempts = rows.filter((r) => r.count === n);
            return attempts.length >= 2 && attempts.every((r) => r.pass);
          })
          .at(-1) ?? null,
      firstMiss:
        counts.find(
          (n) => n > (top ?? -1) && rows.some((x) => x.count === n && (!x.pass || !x.quality)),
        ) ?? null,
    };
  }
  console.log(report.capacity);
  write(join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  copyFileSync(fileURLToPath(new URL('index.html', import.meta.url)), join(out, 'index.html'));
} finally {
  await browser.close();
}
