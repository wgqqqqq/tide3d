// Aggregate repeated runs with equal viewport, quality and control policy.
// A directory must contain a pair or a single strict.json for the old SDK.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

const groups = new Map();
let reference;
for (const arg of process.argv.slice(2)) {
  const sep = arg.indexOf('=');
  assert(sep > 0, 'Use before=dir after=dir three=dir (repeat for multiple trials)');
  const name = arg.slice(0, sep);
  const dir = arg.slice(sep + 1);
  const mode = name === 'three' ? 'three' : 'strict';
  const a = JSON.parse(await readFile(join(dir, mode + '.json'), 'utf8'));
  const shared = {
    rev: a.rev,
    entryHash: a.entryHash,
    browser: a.browser,
    canvas: a.canvas,
    walk: a.walk,
    fixed: a.fixed,
    samples: a.intervals.length,
  };
  reference ??= shared;
  assert.deepEqual(shared, reference, 'Mixed games, versions, sizes, clocks or sample lengths');
  assert.equal(a.mode, mode);
  assert(a.unchanged && !a.failures.length && !a.errors.length && a.displacement > 0);
  assert(
    a.intervals.length >= 30 &&
      a.trace.length === a.gameMs.length &&
      a.gameMs.length === a.intervals.length,
  );
  assert(a.trace.every((t) => t.width === a.canvas[0] && t.height === a.canvas[1]));
  if (mode === 'strict') assert(a.backendReady && a.tide);
  if (!groups.has(name)) groups.set(name, []);
  groups.get(name).push(a);
}
assert(groups.size, 'Specify at least one run');
function stats(values) {
  if (!values.every(Number.isFinite)) return;
  values.sort((a, b) => a - b);
  const n = values.length;
  return {
    mean: values.reduce((s, x) => s + x, 0) / n,
    p50: (values[Math.floor(n / 2)] + values[Math.floor((n - 1) / 2)]) / 2,
    p95: values[Math.ceil(n * 0.95) - 1],
  };
}
function summary(trials) {
  const intervals = trials.flatMap((a) => a.intervals);
  const render = trials.flatMap((a) => a.gameMs);
  const frames = trials.flatMap((a) => a.trace);
  const aggregate = stats(intervals);
  // Event counts overlap. Associate the application render duration with the
  // same call, regardless of the clock used for inter-submission intervals.
  const slow = frames.filter((_, i) => render[i] > 30);
  const fields = [
    'geometryBytes',
    'poseBytes',
    'indexBytes',
    'matrixMs',
    'batchMs',
    'syncMs',
    'submitMs',
  ];
  return {
    n: frames.length,
    submitHz: 1000 / aggregate.mean,
    trialsHz: trials.map((a) => a.renderHz),
    intervalMs: aggregate,
    renderMs: stats(render),
    ...Object.fromEntries(fields.map((key) => [key, stats(frames.map((f) => f[key]))])),
    ...(frames.every((f) => Number.isFinite(f.indexBytes))
      ? {
          renderOver30ms: {
            count: slow.length,
            shaderRefresh: slow.filter((f) => f.shaderUpdates >= 5).length,
            indexOver1MB: slow.filter((f) => f.indexBytes >= 1e6).length,
          },
        }
      : {}),
  };
}
console.log(
  JSON.stringify(
    {
      reference,
      results: Object.fromEntries([...groups].map(([name, trials]) => [name, summary(trials)])),
    },
    null,
    2,
  ),
);
