import { test } from 'node:test';
import assert from 'node:assert/strict';
import { percentile, summarize } from './stats.mjs';

test('nearest-rank percentiles and weighted energy per frame', () => {
  assert.equal(percentile([4, 2, 8, 9], 0.5), 4);
  assert.equal(percentile([4, 2, 8, 9], 0.99), 9);
  const runs = [],
    quality = [];
  for (const chapter of [0, 1, 2])
    for (const host of ['three', 'web', 'native']) {
      if (host !== 'three') quality.push({ chapter, host, mae: 0.4, pctOver16: 0.1 });
      for (const round of [0, 1]) {
        runs.push({
          round,
          chapter,
          host,
          before: { watts: 0.4 },
          after: { watts: 0.6 },
          paced: {
            cpuBusy: 0.5,
            energy: { seconds: 1 + round, 'GPU Energy [nJ]': 3e9 },
            watts: 3 / (1 + round),
            ms: 1000 * (1 + round),
            starts: [0, 17, 45],
          },
          serial: round === 0 ? { ms: 35, groups: [7, 15, 35] } : null,
        });
      }
    }
  const { rows } = summarize({ meta: { frames: 3 }, runs, quality });
  assert.equal(rows.length, 9);
  assert.deepEqual(rows[0].finalDrainMs, [955, 1955]);
  assert.throws(() =>
    summarize({ meta: { frames: 3 }, runs: [...runs.slice(1), runs[1]], quality }),
  );
  assert.equal(rows[0].mj, 1000);
  assert.equal(rows[0].idle, 0.5);
  assert.equal(rows[0].watts, 2);
  assert.equal(rows[1].missed, 1);
  assert.equal(rows[1].paced, 2);
  assert.equal(rows[1].jank, 2);
  assert.equal(rows[2].p99, 20);
  const bounded = { meta: { frames: 3, maxInFlight: 2 }, runs, quality };
  assert.throws(() => summarize(bounded));
  for (const { paced } of runs)
    Object.assign(paced, {
      maxInFlight: 2,
      peakTracked: 2,
      throttleMs: [0, 0, 6],
      submit: [1, 2, 3],
      groups: [paced.ms],
    });
  assert.equal(summarize(bounded).rows[0].throttleP99, 6);
  assert.deepEqual(
    summarize(bounded).rows[0].longIntervals,
    [0, 1].map((round) => ({
      round,
      index: 2,
      intervalMs: 28,
      previousSubmitMs: 2,
      fenceMs: 6,
    })),
  );
  assert.equal(rows[0].idleWarning, false);
  runs[1].before.watts = 1.6;
  assert.equal(summarize(bounded).rows[0].idleWarning, true);
  runs[1].before.watts = 0;
  assert.equal(summarize(bounded).rows[0].idleWarning, true);
  runs[0].paced.peakTracked = 3;
  assert.throws(() => summarize(bounded));
  assert.throws(() => summarize({ meta: { frames: 3 }, runs: runs.slice(1), quality }));
});
