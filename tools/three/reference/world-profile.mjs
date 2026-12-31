// Copy this harness and tools/agent/frame-costs.mjs into both checkouts. Use a single revision's unmodified
// game and driver per run. Compare the same camera, positions and frame count.
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { build, engineId, run } from '../../agent/host.mjs';
import { hash } from '../../agent/archive.mjs';
import { bridgeCosts, frameCosts, pipelineCosts } from '../../agent/frame-costs.mjs';
import { measure } from '../../agent/replay.mjs';
import { summary } from '../../compare/frame-metrics.mjs';
const [out = 'target/r58/sample', host = 'macos', mode = 'paced', game = 'last-oil', depth = '2'] =
  process.argv.slice(2);
assert.ok(['macos', 'web'].includes(host));
assert.ok(['paced', 'continuous', 'trace', 'pipeline', 'bridge'].includes(mode));
assert.ok(['last-oil', 'orbit-foundry'].includes(game));
const queueProbe = process.env.TIDE_WEB_QUEUE_PROBE;
if (queueProbe) {
  assert.equal(host, 'web');
  assert.equal(mode, 'pipeline');
  assert(['immediate', 'split', 'grouped', 'camera'].includes(queueProbe));
}
const orbit = game === 'orbit-foundry';
const pipeline = mode === 'pipeline';
const bridge = mode === 'bridge';
const measureTimings = process.env.TIDE_RENDER_TIMINGS === '1';
if (bridge) assert.equal(host, 'macos');
const trace = mode === 'trace',
  paced = mode === 'paced',
  detailed = paced || trace,
  ticks = paced ? 240 : orbit ? 482 : 600;
await mkdir(out, { recursive: true });
const { bundle, buildId } = await build('examples/' + game + '/main.ts');
// Isolate matrix batching on the same engine and SDK. Mask the capability
// before renderer creation. No hooks or counters run inside the frame loop.
const immediate = process.env.TIDE_IMMEDIATE_MATRICES === '1';
if (immediate) assert.equal(host, 'macos');
const executable = immediate
  ? Buffer.concat([Buffer.from(
      'if (!globalThis.__native?.target_draw_batch) throw Error("Missing batch support");\n' +
      'globalThis.__native.target_draw_batch = undefined;\n',
    ), bundle])
  : bundle;
const events = orbit
  ? JSON.parse(await readFile('examples/orbit-foundry/repair.json')).events.filter(
      (e) => e.tick <= ticks,
    )
  : [];
const {
  profile: p,
  png,
  diagnostics,
} = await run({
  host,
  bundle: executable,
  seed: 42,
  ticks,
  frames: ticks,
  events,
  levelTicks: [ticks],
  headless: false,
  capture: true,
  paced,
  trace,
  queueProbe,
  frameCosts: true,
  measureTimings,
  ...(pipeline && { maxInFlight: Number(depth) }),
  ...(bridge && { bridgeProfile: true }),
  colorTimestamps: host === 'macos' && trace && process.env.TIDE_GPU_TIMESTAMPS === '1',
  renderPhases: detailed,
});
assert.deepEqual(diagnostics, []);
if (!orbit) assert.deepEqual(p.boundInstances, { min: 1000, max: 1000, frames: ticks });
assert.equal(p.cpuMs.samples.length, ticks);
if (pipeline) {
  assert.equal(p.draws.length, ticks);
  assert.equal(p.triangles.length, ticks);
} else assert.equal(p.queueMs.samples.length, ticks);
const { watch, orbit: pilot } = p.checkpoints[0].state.components;
const { market, tick, hp } = watch ?? {};
if (orbit) {
  if (paced) assert.deepEqual([pilot.delivered, pilot.repair], [[0], 10]);
  else assert.deepEqual([pilot.phase, pilot.ticksLeft, pilot.fixed], ['won', 1150, true]);
} else
  assert.deepEqual(
    [tick, hp, market.visible, market.violations, market.poseBytes, market.floor],
    [ticks, 3, 1000, 0, 0, 1],
  );
const metrics = detailed
  ? measure(p, ticks)
  : { cpuMs: summary(p.cpuMs.samples), fullMs: pipeline ? null : summary(p.queueMs.samples) };
const fields = [
  'extractionMapped',
  'extractionChanges',
  'frameLiveChanges',
  'frameCandidateChanges',
  'frameInputInvalidations',
  'frameTopologyInvalidations',
  'extractionReuses',
  'extractionPasses',
  'matrixScanned',
  'nodesVisited',
  'frameScanned',
  'frameReused',
  'frameCaptured',
  'frameTests',
  'frameChanges',
  'frameFallbacks',
  'textureBytes',
  'textureUploads',
  'frameBytes',
  'nativeCullTests',
  'draws',
  'triangles',
  'instances',
  'materialVariants',
  'materialReused',
  'simpleMaterials',
  'geometryUploads',
  'geometryReused',
  'worldClassified',
  'worldRetained',
  'worldRebuilds',
  'worldBytes',
  'worldPatchRows',
  'worldSkipped',
  'worldResolved',
  'worldIndexed',
  'framePreparedBatches',
  'framePreparedInstances',
  'viewNative',
  'shadowReuses',
  'texturePatchUploads',
  'texturePatchBytes',
  'worldBatches',
  'transferBytes',
  'instanceBytes',
];
const last = Object.fromEntries(fields.map((k) => [k, p.lastFrame[k] ?? null]));
// These timestamps bracket queue.submit calls and promise delivery, not
// GPU execution. Compare only instrumented runs at the same queue depth.
const queueTiming = {};
if (queueProbe) {
  for (const name of ['firstSubmitMs', 'lastSubmitMs', 'callbackMs']) {
    const values = p.queueTiming[name];
    assert.equal(values.length, ticks);
    const mean = values.reduce((sum, ms) => sum + ms, 0) / ticks;
    queueTiming[name] = { mean: +mean.toFixed(5), ...summary(values) };
  }
}
const result = {
  engineId: engineId(),
  measureTimings: measureTimings || detailed,
  ...(immediate && { immediateMatrices: true, instrumented: hash(executable) }),
  buildId,
  host,
  backend: p.backend,
  adapter: p.adapter,
  browser: p.browser,
  mode,
  ticks,
  ...(queueProbe && { queueProbe, queueSubmits: p.queueSubmits, queueTiming }),
  modeOverride: process.env.TIDE_RENDER_BUNDLES ?? null,
  png: hash(png),
  game,
  market,
  pilot,
  last,
  costs: pipeline ? null : frameCosts(p),
  ...(pipeline && { pipeline: pipelineCosts(p) }),
  ...(bridge && { bridge: bridgeCosts(p) }),
  colorTimestampsRequested: host === 'macos' && trace && process.env.TIDE_GPU_TIMESTAMPS === '1',
  layout:
    detailed && p.renderPhases[0].frameScanned !== undefined
      ? Object.fromEntries(
          [
            'frameScanned',
            'frameReused',
            'frameCaptured',
            'frameBytes',
            'extractionMapped',
            'extractionChanges',
            'frameLiveChanges',
            'frameCandidateChanges',
            'frameInputInvalidations',
            'frameTopologyInvalidations',
            'frameChanges',
            'frameFallbacks',
            'textureBytes',
            'textureUploads',
            'transferBytes',
          ]
            .filter((k) => p.renderPhases.every((r) => Number.isFinite(r[k])))
            .map((k) => {
              const data = p.renderPhases.map((r) => r[k]);
              return [
                k,
                {
                  ...summary(data),
                  total: data.reduce((a, b) => a + b, 0),
                  active: data.filter(Boolean).length,
                },
              ];
            }),
        )
      : null,
  bundles: p.renderBundles ?? null,
  drawHash: detailed || pipeline ? hash(JSON.stringify(p.draws)) : null,
  triangleHash: detailed || pipeline ? hash(JSON.stringify(p.triangles)) : null,
  ...metrics,
};
await writeFile(join(out, 'frame.png'), png);
await writeFile(join(out, 'summary.json'), JSON.stringify(result, null, 2) + '\n');
console.log(
  out,
  metrics.cpuMs.median ?? metrics.cpuMs.p50,
  pipeline ? result.pipeline : (metrics.fullMs.median ?? metrics.fullMs.p50),
  last,
  p.renderBundles,
);
