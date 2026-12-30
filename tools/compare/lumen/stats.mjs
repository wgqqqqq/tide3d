import assert from 'node:assert/strict';
const diff = (times) => times.slice(1).map((t, i) => t - times[i]);
export const percentile = (xs, p) => xs.slice().sort((a, b) => a - b)[Math.ceil(xs.length * p) - 1];
const avg = (xs) => xs.reduce((s, n) => s + n, 0) / xs.length;
const round = (n) => +n.toFixed(3);

export function summarize({ meta, runs, quality }) {
  const rows = [];
  for (let chapter = 0; chapter < 3; chapter++) {
    for (const host of ['three', 'web', 'native']) {
      const trials = runs.filter((r) => r.chapter === chapter && r.host === host);
      assert.equal(trials.length, 2);
      assert.deepEqual(trials.map((r) => r.round).sort(), [0, 1]);
      for (const { paced } of trials) {
        assert.equal(paced.starts.length, meta.frames);
        assert(paced.energy.seconds > 0 && paced.energy['GPU Energy [nJ]'] > 0);
      }
      const serial = trials.find((r) => r.serial).serial;
      assert.equal(serial.groups.length, meta.frames);
      const waits = diff([0, ...serial.groups]);
      const gaps = trials.flatMap((r) => diff(r.paced.starts));
      const seconds = trials.reduce((s, r) => s + r.paced.energy.seconds, 0);
      const energy = trials.reduce((s, r) => s + r.paced.energy['GPU Energy [nJ]'] * 1e-9, 0);
      const times = trials.map((r) => r.paced.ms);
      const gpuW = trials.map((r) => r.paced.watts);
      const idle = trials.flatMap((r) => [r.before.watts, r.after.watts]);
      const diffRGB = quality.find((r) => r.chapter === chapter && r.host === host);
      if (host !== 'three') assert(diffRGB);
      rows.push({
        host,
        chapter,
        serial: round((meta.frames * 1000) / serial.ms),
        median: round(percentile(waits, 0.5)),
        p95: round(percentile(waits, 0.95)),
        p99: round(percentile(waits, 0.99)),
        missed: waits.filter((d) => d > 1000 / 60).length,
        paced: round((1000 * meta.frames) / avg(times)),
        jank: gaps.filter((t) => t > 25).length,
        intervalP99: round(percentile(gaps, 0.99)),
        watts: round(energy / seconds),
        mj: round((energy * 1000) / (trials.length * meta.frames)),
        idle: round(avg(idle)),
        finalDrainMs: trials.map((r) => round(r.paced.ms - r.paced.starts.at(-1))),
        systemCpuBusy: trials.map((r) => round(r.paced.cpuBusy)),
        idleSamples: idle.map(round),
        samples: gpuW.map(round),
        cadence: times.map((t) => round((1000 * meta.frames) / t)),
        mae: diffRGB?.mae ?? 0,
        pctOver16: diffRGB?.pctOver16 ?? 0,
      });
    }
  }
  return { meta, rows };
}
