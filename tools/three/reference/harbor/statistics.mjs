import assert from 'node:assert/strict';

// One step per frame. Both the scripted save and the winning frame are
// in "active". Never count the ten frozen exit frames as gameplay.
const spans = {
  active: [101, 1590],
  startup: [1, 100],
  center: [101, 679],
  street: [680, 754],
  quay: [755, 834],
  map: [835, 999],
  save: [1000, 1000],
  guard: [1001, 1399],
  east: [1400, 1590],
};

export function summarize(profiles) {
  const report = {};
  for (const [name, [first, last]] of Object.entries(spans)) {
    const count = profiles.length * (last - first + 1);
    const row = (report[name] = { first, last, count });
    for (const key of ['stepMs', 'cpuMs', 'queueMs']) {
      const samples = profiles.flatMap((p) => p[key].slice(first - 1, last)).sort((a, b) => a - b);
      assert.ok(count > 0 && count === samples.length);
      const percentile = (q) => Number(samples[Math.ceil(count * q) - 1].toFixed(4));
      row[key] = {
        p50: percentile(0.5),
        p95: percentile(0.95),
        p99: percentile(0.99),
        max: percentile(1),
      };
    }
  }
  return report;
}
