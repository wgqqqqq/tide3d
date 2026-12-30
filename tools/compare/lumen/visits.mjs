import assert from 'node:assert/strict';

const round = (n) => +n.toFixed(4);
function median(a) {
  if (!a.length || a.some((n) => !Number.isFinite(n))) return null;
  const list = a.slice().sort((x, y) => x - y);
  return round((list[Math.floor((list.length - 1) / 2)] + list[Math.floor(list.length / 2)]) / 2);
}

export function visits({ groups, starts, submit, probe, trace }, { order, span }, cycles) {
  const total = order.length * span * cycles;
  assert(span >= 2 && cycles >= 2);
  for (const array of [groups, starts, submit]) assert.equal(array.length, total);
  if (probe) assert.equal(probe.length, total);
  const latency = groups.map((end, i) => end - starts[i]);
  assert(latency.every((ms, i) => Number.isFinite(ms) && ms >= submit[i] - 0.01 && submit[i] >= 0));
  const result = [];
  for (let index = 0; index < total; index += span) {
    const steady = probe?.slice(index + 1, index + span);
    const counters = trace?.[index];
    const { syncMs, updateMs, transferBytes, envHits, envBakes } = probe?.[index] ?? {};
    result.push({
      chapter: order[(index / span) % order.length],
      cycle: Math.floor(index / span / order.length),
      firstMs: round(latency[index]),
      over: latency[index] > 1000 / 60,
      submitMs: round(submit[index]),
      completeMedianMs: median(latency.slice(index + 1, index + span)),
      submitMedianMs: median(submit.slice(index + 1, index + span)),
      updateMedianMs: steady ? median(steady.map((x) => x.updateMs)) : null,
      first: { syncMs, updateMs, transferBytes, envHits, envBakes },
      counters,
    });
  }
  return result;
}

export function aggregate(runs) {
  const rows = [];
  for (const mode of new Set(runs.map((r) => r.mode))) {
    const blocks = runs.filter((r) => r.mode === mode).flatMap((r) => r.blocks);
    for (const chapter of [...new Set(blocks.map((b) => b.chapter))].sort()) {
      const all = blocks.filter((b) => b.chapter === chapter);
      const returns = all.filter((b) => b.cycle > 0);
      assert(returns.length);
      rows.push({
        mode,
        chapter,
        firstVisit: median(all.filter((b) => !b.cycle).map((b) => b.firstMs)),
        returns: returns.length,
        over: returns.filter((b) => b.over).length,
        reentry: median(returns.map((b) => b.firstMs)),
        reentrySubmit: median(returns.map((b) => b.submitMs)),
        steady: median(returns.map((b) => b.completeMedianMs)),
        steadySubmit: median(returns.map((b) => b.submitMedianMs)),
        update: median(returns.map((b) => b.updateMedianMs)),
      });
    }
  }
  return rows;
}
