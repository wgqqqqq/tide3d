// Relate each long start interval to the *preceding* submission and the
// *current* timer and oldest fence. These fields may overlap. Do not sum.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { native } from './hosts.mjs';
const out = resolve(process.argv[2] ?? 'target/lumen-perf');
mkdirSync(out, { recursive: true });
const meta = {
  rev: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  frames: 480,
  hz: 60,
  width: 1920,
  height: 1080,
  limit: 2,
};
const round = (x) => +x.toFixed(4);
function quantile(values, q) {
  if (!values.every(Number.isFinite)) return null;
  const ordered = values.toSorted((a, b) => a - b);
  return round(ordered[Math.ceil(q * ordered.length) - 1]);
}
const rows = [];
for (const chapter of [2, 3]) {
  const { frames, hz, width, height, limit } = meta;
  const job = await native({
    out,
    chapter,
    width,
    height,
    sequence: { order: [chapter], span: frames, times: [] },
    warmup: 0,
  });
  try {
    await job.run([48, 8, 0]);
    const { trace, starts, throttleMs, submit, ms } = await job.run([frames, frames, hz, limit]);
    assert.equal(trace.length, frames);
    const spans = [];
    for (let i = 1; i < frames; i++) {
      const prev = trace[i - 1],
        curr = trace[i];
      // A poll reporting an empty queue retires every pending fence. Only
      // the actual tracked count determines whether this start needs a poll.
      assert.equal(curr.throttleChecked, prev.tracked === limit);
      if (!curr.throttleChecked) assert.equal(throttleMs[i], 0);
      spans.push({
        index: i,
        interval: round(starts[i] - starts[i - 1]),
        previousSubmit: round(submit[i - 1]),
        previousEncode: round(prev.encodeMs),
        previousQueue: round(prev.queueSubmitMs),
        slept: round(curr.paceMs),
        oversleep: round(curr.paceMs - curr.requestedPaceMs),
        late: round(curr.lateMs),
        fence: round(throttleMs[i]),
      });
    }
    const stats = {};
    for (const k of Object.keys(spans[0]).slice(1)) {
      const vals = spans.map((s) => s[k]);
      stats[k] = { median: quantile(vals, 0.5), p99: quantile(vals, 0.99), max: quantile(vals, 1) };
    }
    const long = spans.filter((s) => s.interval > 1500 / hz);
    const checks = trace.filter((t) => t.throttleChecked).length;
    rows.push({ chapter, fps: round((1000 * frames) / ms), checks, stats, long });
    console.log(chapter, stats, long.length);
  } finally {
    await job.close();
  }
}
writeFileSync(join(out, 'cadence.json'), JSON.stringify({ meta, rows }, null, 2));
