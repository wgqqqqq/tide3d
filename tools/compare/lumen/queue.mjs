// A deliberately unpaced workload. Attribute backlog to the queue limit
// independently of changes in shader cost, animation or the host clock.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { native } from './hosts.mjs';
import { percentile } from './stats.mjs';

const out = resolve(process.argv[2] || 'target/lumen-perf');
mkdirSync(out, { recursive: true });
const width = 1920,
  height = 1080,
  frames = 480;
const job = await native({ out, chapter: 2, width, height, shot: join(out, 'queue.png') });
const samples = [];
try {
  for (const limit of [0, 2, 2, 0]) {
    const t = await job.run([frames, frames, 0, limit]);
    assert.equal(t.maxInFlight, limit);
    assert.equal(t.peakTracked, limit);
    assert.equal(t.starts.length, frames);
    assert.equal(t.groups.length, 1);
    assert.equal(t.draws, samples[0]?.draws ?? t.draws);
    const row = {
      maxInFlight: limit,
      peakTracked: t.peakTracked,
      draws: t.draws,
      ms: t.ms,
      fps: (1000 * frames) / t.ms,
      finalDrainMs: t.ms - t.starts.at(-1),
      submitMedian: percentile(t.submit, 0.5),
      waitP99: percentile(t.throttleMs, 0.99),
    };
    samples.push(row);
    console.log(limit, row.ms.toFixed(2), row.finalDrainMs.toFixed(2));
  }
  writeFileSync(
    join(out, 'queue.json'),
    JSON.stringify({ info: job.info, frames, width, height, samples }, null, 2),
  );
} finally {
  job.close();
}
