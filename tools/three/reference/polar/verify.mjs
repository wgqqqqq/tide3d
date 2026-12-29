// Cross-platform parity compares each game only with itself.
import { launch } from '../../../compare/browser.mjs';
import { frameDiff } from '../capture-run.mjs';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { out, build } from './harness.mjs';

const read = (f) => JSON.parse(readFileSync(f));
function equal(a, b) {
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) < 1e-5;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return a === b;
  return (
    Object.keys(a).length === Object.keys(b).length &&
    Object.keys(a).every((k) => Object.hasOwn(b, k) && equal(a[k], b[k]))
  );
}
const browser = await launch();
const record = [];
let ok = true;
try {
  const page = await browser.newPage();
  for (const [first, other] of [
    ['three', 'webkit'],
    ['web', 'metal'],
  ]) {
    const pure = first === 'three';
    const builds = {};
    for (const [version, suite] of [
      ['v1', 'story'],
      ['v2', 'story'],
      ['v2', 'change'],
    ]) {
      if (process.argv[2] && process.argv[2] !== version) continue;
      const dirs = [first, other].map((h) => join(out, version, h, suite));
      const pair = dirs.map((dir) => read(join(dir, 'result.json')));
      const counts = dirs.map((dir) => Object.values(read(join(dir, 'checks.json'))));
      const failures = counts.map((c) => c.filter((x) => !x).length);
      const failedStates = [],
        diffs = {};
      assert.equal(counts[0].length, counts[1].length);
      for (let i = 0; i < (suite === 'story' ? 2 : 3); i++) {
        const [a, b] = pair.map((r) => r.parts[i]);
        builds[a.from] ??= (await build(pure, a.from)).buildId;
        assert.equal(a.playable, builds[a.from]);
        assert.equal(a.playable, b.playable);
        assert.equal(a.buildId, b.buildId);
        assert.equal(a.part, b.part);
        assert.deepEqual(Object.keys(a.states).sort(), Object.keys(b.states).sort());
        for (const [tag, x] of Object.entries(a.states)) {
          const key = a.part + '/' + tag;
          const y = b.states[tag];
          for (const state of [x, y]) assert.deepEqual([state.width, state.height], [1280, 800]);
          for (const field of ['trial', 'history', 'before', 'eye', 'steps']) {
            if (!equal(x[field], y[field])) failedStates.push(key + '/' + field);
          }
          diffs[key] = await frameDiff(page, ...dirs.map((dir) => join(dir, key + '.png')));
        }
      }
      const values = Object.values(diffs).map((d) => d.mae);
      const max = Math.max(...values);
      const mean = Number((values.reduce((a, b) => a + b) / values.length).toFixed(4));
      const score = {
        first,
        other,
        version,
        suite,
        checks: counts[0].length,
        failures,
        failedStates,
        frames: values.length,
        mean,
        max,
      };
      console.log(JSON.stringify(score));
      record.push({ ...score, diffs });
      if (failures.some(Boolean) || failedStates.length) ok = false;
    }
  }
  writeFileSync(
    join(out, 'parity' + (process.argv[2] ?? '') + '.json'),
    JSON.stringify(record, null, 2) + '\n',
  );
} finally {
  await browser.close();
}
if (!ok) process.exitCode = 1;
