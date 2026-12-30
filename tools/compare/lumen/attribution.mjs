// Exploratory probes only. Different materials or cameras are not quality baselines.
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { launch } from '../browser.mjs';
import { native, web } from './hosts.mjs';

const [
  folder = 'target/lumen-perf',
  systems = 'native,web,three',
  roundsArg = '2',
  binary,
  previous,
] = process.argv.slice(2);
const out = resolve(folder);
mkdirSync(out, { recursive: true });
const hosts = systems.split(',');
const rounds = Number(roundsArg),
  warm = 24,
  frames = 72,
  total = warm + frames;
assert(
  Number.isInteger(rounds) &&
    rounds > 0 &&
    hosts.every((h) => ['native', 'web', 'three'].includes(h)),
);
const cases = [
  'control',
  'ordered',
  'paused',
  'small',
  'basic',
  'fixed',
  'fixed-grouped',
  'fixed-shared',
  'fixed-one',
];
const round = (x) => +x.toFixed(5);
function med(nums) {
  if (!nums?.length || !nums.every(Number.isFinite)) return null;
  const a = nums.toSorted((x, y) => x - y);
  return round((a[Math.floor(a.length / 2)] + a[Math.floor((a.length - 1) / 2)]) / 2);
}
const samples = [],
  meta = {
    revision: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
    previous: previous ?? null,
    chrome: null,
    warm,
    frames,
    rounds,
    width: 1920,
    height: 1080,
    scope:
      'Diagnostic studies only. GPU timestamps cover the main indexed render pass where supported.',
  };
const browser = hosts.some((h) => h !== 'native') ? await launch() : null;
meta.chrome = browser?.version() ?? null;
try {
  for (let index = 0; index < rounds; index++) {
    for (const host of hosts) {
      for (const mode of index % 2 ? cases.toReversed() : cases) {
        const sequence = { order: [3], span: total, times: [], study: mode };
        const job = await (host === 'native' ? native : web)({
          out,
          host,
          chapter: 3,
          width: meta.width,
          height: meta.height,
          sequence,
          warmup: 0,
          browser,
          timestamps: true,
          binary,
          previous,
          sdk: previous ? join(previous, '../tide3d-three') : undefined,
        });
        try {
          for (const depth of mode === 'control' ? (index % 2 ? [2, 1] : [1, 2]) : [1]) {
            const r = await job.run(depth === 1 ? [total, 1, 0] : [total, total, 0, 2]);
            const p = r.probe.slice(-frames),
              t = r.trace?.slice(-frames);
            const used = r.ms - r.starts[warm];
            const get = (list, key) => med(list?.map((v) => v[key]));
            const record = {
              round: index,
              host,
              mode,
              depth,
              draws: get(p, 'calls'),
              triangles: get(p, 'triangles'),
              fps: round((1000 * frames) / used),
              meanMs: round(used / frames),
              submitMs: med(r.submit.slice(warm)),
              completeMs:
                depth === 1
                  ? med(r.groups.slice(warm).map((x, j) => x - r.starts[j + warm]))
                  : null,
              waitMs:
                depth === 1
                  ? med(
                      r.groups
                        .slice(warm)
                        .map((x, j) => x - r.starts[j + warm] - r.submit[j + warm]),
                    )
                  : null,
              updateMs: get(p, 'updateMs'),
              syncMs: get(p, 'syncMs'),
              instanceBytes: get(p, 'instanceBytes'),
              transferBytes: get(p, 'transferBytes'),
              queueMs: get(t, 'queueSubmitMs'),
              encodeMs: get(t, 'encodeMs'),
              gpuMs: get(t, 'gpuMs'),
              gpuSamples: t?.filter((f) => Number.isFinite(f.gpuMs)).length ?? 0,
              writes: get(t, 'writes'),
              allocations: get(t, 'allocations'),
            };
            assert.equal(record.triangles, 30000);
            assert.equal(
              record.draws,
              mode === 'fixed-one'
                ? 1
                : mode === 'fixed-grouped' ||
                    (!previous &&
                      host !== 'three' &&
                      mode !== 'ordered' &&
                      !mode.startsWith('fixed'))
                  ? 11
                  : 50,
            );
            if (host !== 'three') {
              assert.equal(
                record.instanceBytes,
                mode === 'paused' || mode.startsWith('fixed') ? 0 : 340000,
              );
              if (!mode.startsWith('fixed')) assert.equal(get(p, 'boundInstances'), 5000);
            }
            samples.push(record);
            console.log(
              index,
              host,
              mode,
              depth,
              record.completeMs,
              record.submitMs,
              record.gpuMs,
              record.fps,
            );
          }
        } finally {
          await job.close();
        }
      }
    }
  }
} finally {
  await browser?.close();
}
const rows = samples
  .filter((r) => !r.round)
  .map(({ host, mode, depth }) => {
    const series = samples.filter((r) => r.host === host && r.mode === mode && r.depth === depth);
    return {
      host,
      mode,
      depth,
      ...Object.fromEntries(
        Object.keys(series[0])
          .slice(4)
          .map((k) => [k, med(series.map((x) => x[k]))]),
      ),
    };
  });
writeFileSync(join(out, 'attribution.json'), JSON.stringify({ meta, rows, samples }, null, 2));
