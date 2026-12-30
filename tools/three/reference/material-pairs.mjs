// Keep the host, driver, upstream files, input and game identical. Only the
// selected SDK modules are read from the baseline for A.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { bundleGame } from '../native/game-bundle.mjs';
import { build, engineId, run } from '../../agent/host.mjs';
import { hash } from '../../agent/archive.mjs';
import { measure } from '../../agent/replay.mjs';

const [out = 'target/material-pairs', route = 'guard', host = 'macos', mode = 'materials'] =
  process.argv.slice(2);
assert(['materials', 'scene'].includes(mode));
const incremental = mode === 'scene';
const baseline = incremental
  ? '454468b7a85f013d10d129d1abc9452bb85a2aed'
  : 'a164a2e236e35e614fc32bf63428cbdb76aac0de';
const files = [
  'packages/engine/game.js',
  'packages/three/scene.js',
  ...(incremental
    ? ['packages/engine/identity.js', 'packages/three/instances.js']
    : ['packages/three/scene-materials.js']),
];
assert(['web', 'macos'].includes(host));
assert(['guard', 'main', 'warehouse'].includes(route));
const warehouse = route === 'warehouse';
const entry = 'examples/' + (warehouse ? 'warehouse' : 'beacon-isles') + '/main.ts';
const ticks = { guard: 540, main: 1320, warehouse: 240 }[route];
const levelTicks = {
  guard: [
    30, 55, 80, 172, 220, 229, 230, 232, 268, 274, 275, 292, 316, 319, 320, 398, 499, 500, 540,
  ],
  main: [103, 283, 683, 810, 903, 1140, 1320],
}[route];
const input = route === 'guard' ? 'guard-replay' : 'replay';
const events = warehouse
  ? ['dispatch', 'camera'].flatMap((action, i) =>
      [true, false].map((pressed, j) => ({ tick: 1 + i * 64 + j, action, pressed })),
    )
  : JSON.parse(await readFile('examples/beacon-isles/' + input + '.json', 'utf8')).events;
const used = new Set();
const A = await bundleGame(entry, {
  before: ['tools/agent/seed.js'],
  after: ['tools/agent/driver.js'],
  plugins: [
    {
      name: 'baseline-' + mode,
      setup(api) {
        api.onLoad({ filter: /\.js$/ }, ({ path }) => {
          const file = relative(process.cwd(), path);
          if (!files.includes(file)) return;
          used.add(file);
          return { contents: execFileSync('git', ['show', baseline + ':' + file]) };
        });
      },
    },
  ],
});
assert.deepEqual(used, new Set(files));
const B = await build(entry);
assert.notEqual(A.buildId, B.buildId);
const config = {
  seed: 42,
  host,
  events,
  ticks,
  frames: ticks,
  paced: true,
  headless: false,
  capture: true,
  levelTicks,
};
const report = {
  baseline,
  files,
  route,
  host,
  ticks,
  inputHash: hash(JSON.stringify(config)),
  engineId: engineId(),
  A: A.buildId,
  B: B.buildId,
  runs: [],
};
await mkdir(out, { recursive: true });
let expected;
// Collect B with extra timers only after both orders. Exclude it from A/B.
for (const label of ['A', 'B', 'B', 'A', 'diagnostic']) {
  const renderPhases = label === 'diagnostic';
  const result = await run({
    ...config,
    renderPhases,
    bundle: label === 'A' ? A.bundle : B.bundle,
  });
  const { profile, snapshots, png, events: emitted, diagnostics } = result;
  assert.deepEqual(diagnostics, []);
  assert.equal(snapshots.at(-1).tick, ticks);
  const { checkpoints, draws, triangles } = profile;
  if (levelTicks)
    assert.deepEqual(
      checkpoints.map((c) => c.tick),
      levelTicks,
    );
  const checks = { snapshots, emitted, checkpoints, draws, triangles, png: hash(png) };
  expected ??= checks;
  assert.deepEqual(checks, expected);
  const m = measure(profile, ticks);
  report.runs.push({ label, png: checks.png, ...m });
  console.log(route, host, label, m.completedFps, m.fullMs.median, m.fullMs.p95);
}
assert.equal(engineId(), report.engineId);
await writeFile(join(out, route + '-' + host + '.json'), JSON.stringify(report, null, 2) + '\n');
