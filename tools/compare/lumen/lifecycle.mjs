// No energy sampling or image readback inside these serial completion intervals.
import { strict as assert } from 'node:assert';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { cpus } from 'node:os';
import { execFileSync } from 'node:child_process';
import { launch } from '../browser.mjs';
import { native, web, stills } from './hosts.mjs';
import { visits, aggregate } from './visits.mjs';

const out = resolve(process.argv[2] ?? 'target/lumen-perf');
const before = process.argv[3];
const width = 1920,
  height = 1080,
  span = 16,
  cycles = 4;
const hosts = ['three', 'web', 'native'];
const rev = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
function load() {
  let total = 0,
    idle = 0;
  for (const { times } of cpus()) {
    idle += times.idle;
    total += Object.values(times).reduce((a, b) => a + b, 0);
  }
  return { total, idle };
}
const priorRevision = before ? readFileSync(join(before, 'revision.txt'), 'utf8').trim() : null;
if (before) assert.match(priorRevision, /^[a-f0-9]{7,40}$/);
const runs = [];
mkdirSync(out, { recursive: true });
const browser = await launch();
try {
  for (let round = 0; round < stills.length; round++) {
    // Change the starting scene so each workload is first in a fresh
    // renderer once. All measurements include script and submission.
    const order = stills.map((_, i) => (round + i) % stills.length);
    const sequence = { order, span, times: stills.slice(0, 3) };
    const total = span * order.length * cycles;
    const modes = hosts.flatMap((host) =>
      before && host !== 'three' ? [host + '-prior', host] : [host],
    );
    if (round % 2) modes.reverse();
    for (const mode of modes) {
      const [host, prior] = mode.split('-');
      const job = await (host === 'native' ? native : web)({
        out,
        browser,
        host,
        chapter: order[0],
        width,
        height,
        sequence,
        warmup: 0,
        ...(prior
          ? {
              previous: join(before, 'three'),
              binary: join(before, 'offscreen-throughput'),
              sdk: join(before, 'tide3d-three'),
            }
          : {}),
      });
      try {
        const start = load();
        const sample = await job.run([total, 1, 0]);
        const end = load();
        const cpuBusy = 1 - (end.idle - start.idle) / (end.total - start.total);
        const blocks = visits(sample, sequence, cycles);
        if (mode === 'web' || mode === 'native') {
          for (const block of blocks) {
            const { chapter, cycle, first } = block;
            if (chapter === 3) assert.equal(first.boundInstances, 5000);
            if (cycle && (chapter === 2 || chapter === 3)) {
              assert.equal(first.geometryBytes, 0);
              assert.equal(first.geometryHits, chapter === 2 ? 3 : 11);
              if (block.counters) assert.equal(block.counters.uploads, 0);
            }
          }
        }
        if (mode === 'native') {
          const frames = sample.trace;
          assert.equal(frames.length, total);
          assert.equal(frames.at(-1).envFilters, 1);
          assert.equal(frames.at(-1).envHits, cycles - 1);
          assert.equal(frames.filter((f) => f.newTransmission).length, 1);
          for (const frame of frames.slice(order.length * span)) {
            assert.equal(frame.newPipelines, 0);
            assert.equal(frame.newCompute, 0);
            assert.equal(frame.envWrites, frames.at(-1).envWrites);
          }
          assert(blocks.filter((b) => b.chapter === 3).every((b) => b.counters.instances === 5000));
        }
        if (mode === 'web')
          assert.equal(
            sample.probe.reduce((n, f) => n + f.envHits, 0),
            cycles - 1,
          );
        runs.push({ mode, round, cpuBusy, info: job.info, blocks });
        console.log(
          round,
          mode,
          'Nacre ms',
          blocks.filter((b) => b.chapter === 2).map((b) => b.firstMs),
        );
      } finally {
        await job.close();
      }
    }
  }
  const meta = {
    rev,
    width,
    height,
    chrome: browser.version(),
    span,
    cycles,
    rounds: stills.length,
    prior: priorRevision,
  };
  const rows = aggregate(runs);
  writeFileSync(join(out, 'visits.json'), JSON.stringify({ meta, runs }, null, 2));
  writeFileSync(join(out, 'switch.json'), JSON.stringify({ meta, rows }, null, 2));
} finally {
  await browser.close();
}
