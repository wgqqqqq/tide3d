// Copy this harness into both checkouts. Use a single revision's unmodified
// game and driver per run. Compare the same camera, positions and frame count.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { build, engineId, run } from '../../agent/host.mjs';
import { hash } from '../../agent/archive.mjs';
import { measure } from '../../agent/replay.mjs';
import { summary } from '../../compare/frame-metrics.mjs';
const [out = 'target/r55/sample', host = 'macos', mode = 'paced'] = process.argv.slice(2);
assert.ok(['macos', 'web'].includes(host));
assert.ok(['paced', 'continuous'].includes(mode));
const paced = mode === 'paced',
  ticks = paced ? 240 : 600;
await mkdir(out, { recursive: true });
const { bundle, buildId } = await build('examples/last-oil/main.ts');
const {
  profile: p,
  png,
  diagnostics,
} = await run({
  host,
  bundle,
  seed: 42,
  ticks,
  frames: ticks,
  events: [],
  levelTicks: [ticks],
  headless: false,
  capture: true,
  paced,
  renderPhases: paced,
});
assert.deepEqual(diagnostics, []);
assert.deepEqual(p.boundInstances, { min: 1000, max: 1000, frames: ticks });
assert.equal(p.cpuMs.samples.length, ticks);
assert.equal(p.queueMs.samples.length, ticks);
const { market, tick, hp } = p.checkpoints[0].state.components.watch;
assert.deepEqual(
  [tick, hp, market.visible, market.violations, market.poseBytes, market.floor],
  [ticks, 3, 1000, 0, 0, 1],
);
const metrics = paced
  ? measure(p, ticks)
  : { cpuMs: summary(p.cpuMs.samples), fullMs: summary(p.queueMs.samples) };
const fields = [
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
  'worldBatches',
  'transferBytes',
  'instanceBytes',
];
const last = Object.fromEntries(fields.map((k) => [k, p.lastFrame[k] ?? null]));
const result = {
  engineId: engineId(),
  buildId,
  host,
  backend: p.backend,
  adapter: p.adapter,
  browser: p.browser,
  mode,
  ticks,
  modeOverride: process.env.TIDE_RENDER_BUNDLES ?? null,
  png: hash(png),
  market,
  last,
  bundles: p.renderBundles ?? null,
  drawHash: paced ? hash(JSON.stringify(p.draws)) : null,
  triangleHash: paced ? hash(JSON.stringify(p.triangles)) : null,
  ...metrics,
};
await writeFile(join(out, 'frame.png'), png);
await writeFile(join(out, 'summary.json'), JSON.stringify(result, null, 2) + '\n');
console.log(
  out,
  metrics.cpuMs.median ?? metrics.cpuMs.p50,
  metrics.fullMs.median ?? metrics.fullMs.p50,
  last,
  p.renderBundles,
);
