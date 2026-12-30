// JS and Rust use one build. Optional prior SDK comparison uses the same
// Rust scene description with its matching native host. Do not collect energy here: this pass enables diagnostic counters.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { join, resolve } from 'node:path';
import { launch } from '../browser.mjs';
import { native, web } from './hosts.mjs';

const out = resolve(process.argv[2] ?? 'target/lumen-perf');
mkdirSync(out, { recursive: true });
const before = process.argv[3] && resolve(process.argv[3]);
const modes = before ? ['js', 'prior', 'rust'] : ['js', 'rust'];
const width = 1920,
  height = 1080,
  warm = 40,
  frames = 120,
  rounds = 4;
const rev = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const round = (x) => +x.toFixed(4);
function median(numbers) {
  if (!numbers.length || !numbers.every(Number.isFinite)) return null;
  const sorted = numbers.toSorted((a, b) => a - b),
    j = sorted.length / 2;
  return round((sorted[Math.floor(j)] + sorted[Math.ceil(j) - 1]) / 2);
}
function usage() {
  let idle = 0,
    total = 0;
  for (const { times } of cpus()) {
    idle += times.idle;
    total += Object.values(times).reduce((a, b) => a + b);
  }
  return { idle, total };
}
const runs = [],
  rows = [];
const browser = await launch();
const meta = {
  rev,
  previous: before && readFileSync(join(before, 'revision.txt'), 'utf8').trim(),
  width,
  height,
  warm,
  frames,
  rounds,
  chrome: browser.version(),
  adapter: cpus()[0].model,
};
try {
  for (const host of ['native', 'web']) {
    let reference;
    for (let i = 0; i < rounds; i++) {
      for (const mode of i % 2 ? modes.toReversed() : modes) {
        const useBatch = mode !== 'js';
        const draws = mode === 'rust' ? 11 : 50;
        const total = warm + frames;
        const sequence = { order: [3], span: total, times: [], useBatch };
        const job = await (host === 'native' ? native : web)({
          out,
          host,
          browser,
          width,
          height,
          chapter: 3,
          warmup: 0,
          ...(mode === 'prior'
            ? {
                binary: join(before, 'offscreen-throughput'),
                previous: join(before, 'three'),
                sdk: join(before, 'tide3d-three'),
              }
            : {}),
          sequence,
        });
        try {
          const start = usage();
          const { starts, groups, submit, probe, trace } = await job.run([total, 1, 0]);
          const end = usage();
          const cpuBusy = round(1 - (end.idle - start.idle) / (end.total - start.total));
          assert.equal(groups.length, total);
          assert.equal(probe.length, total);
          const steady = probe.slice(warm);
          for (const f of steady) {
            assert.equal(f.calls, draws);
            assert.equal(f.boundInstances, useBatch ? 5000 : 0);
            assert.equal(f.instanceBytes, 5000 * 68);
            assert.equal(f.geometryBytes, 0);
          }
          if (host === 'native') {
            const rgba = readFileSync(join(out, 'capture.rgba'));
            reference ??= rgba;
            assert(rgba.equals(reference), 'Different native last frame');
            for (const f of trace.slice(warm)) {
              assert.equal(f.instances, 5000);
              assert.equal(f.transformRows, useBatch ? 5000 : 0);
              assert.equal(f.allocations, 0);
              assert.equal(f.writes, draws);
            }
          }
          const ms = groups.at(-1) - starts[warm];
          const run = {
            host,
            mode,
            draws,
            round: i,
            cpuBusy,
            ms: round(ms),
            fps: round((1000 * frames) / ms),
            frameMs: median(groups.slice(warm).map((t, j) => t - starts[j + warm])),
            submitMs: median(submit.slice(warm)),
            updateMs: median(steady.map((f) => f.updateMs)),
            syncMs: median(steady.map((f) => f.syncMs)),
            firstTransferBytes: probe[0].transferBytes,
            transferBytes: median(steady.map((f) => f.transferBytes)),
            instanceBytes: median(steady.map((f) => f.instanceBytes)),
            writes: median(trace?.slice(warm).map((f) => f.writes) ?? []),
            allocations: median(trace?.slice(warm).map((f) => f.allocations) ?? []),
            extractMs: useBatch ? median(trace?.slice(warm).map((f) => f.extractMs) ?? []) : null,
            uploadMs: useBatch ? median(trace?.slice(warm).map((f) => f.uploadMs) ?? []) : null,
          };
          runs.push(run);
          console.log(host, i, mode, run.fps, run.updateMs, run.transferBytes);
        } finally {
          await job.close();
        }
      }
    }
    for (const mode of modes) {
      const samples = runs.filter((x) => x.host === host && x.mode === mode);
      const keys = Object.keys(samples[0]).filter((k) => !['host', 'mode', 'round'].includes(k));
      rows.push({
        host,
        mode,
        ...Object.fromEntries(keys.map((key) => [key, median(samples.map((s) => s[key]))])),
      });
    }
    assert(rows.at(-1).transferBytes <= rows.at(-modes.length).transferBytes - 5000 * 64);
  }
  writeFileSync(join(out, 'transforms.json'), JSON.stringify({ meta, rows, runs }, null, 2));
} finally {
  await browser.close();
}
