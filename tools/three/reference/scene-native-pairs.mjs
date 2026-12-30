// Native scene-update A/B. Supply two previously built release tide-agent
// binaries. The driver, game, inspection schedule and current gameplay SDK
// stay fixed. Swap only the matrix/membership JS and the native binary.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, writeFile, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { hash } from '../../agent/archive.mjs';
import { measure } from '../../agent/replay.mjs';
import { bundleGame } from '../native/game-bundle.mjs';

const [previous, current, out = 'target/r53'] = process.argv.slice(2);
assert(previous && current, 'Expected paths to the R52 and current release tide-agent');
const baseline = 'f18c3fda21353ae4a564f8c780d6111f19f0ce4b';
const files = ['packages/engine/identity.js', 'packages/three/scene-membership.js'];
const entry = 'examples/beacon-isles/main.ts';
const used = new Set();
const driver = { before: ['tools/agent/seed.js'], after: ['tools/agent/driver.js'] };
const A = await bundleGame(entry, {
  ...driver,
  plugins: [
    {
      name: 'scene-base',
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
const B = await bundleGame(entry, driver);
assert.notEqual(A.buildId, B.buildId);
const ticks = 540;
const request = JSON.stringify({
  ticks,
  frames: ticks,
  seed: 42,
  headless: false,
  paced: true,
  capture: true,
  events: JSON.parse(await readFile('examples/beacon-isles/guard-replay.json', 'utf8')).events,
  levelTicks: [
    30, 55, 80, 172, 220, 229, 230, 232, 268, 274, 275, 292, 316, 319, 320, 398, 499, 500, 540,
  ],
});
const report = { baseline, files, input: hash(request), A: A.buildId, B: B.buildId, runs: [] };
let expected;
for (const label of ['A', 'B', 'B', 'A']) {
  const binary = label === 'A' ? previous : current;
  const dir = await mkdtemp(join(tmpdir(), 'tide-native-'));
  try {
    await writeFile(join(dir, 'bundle.js'), (label === 'A' ? A : B).bundle);
    await writeFile(join(dir, 'request.json'), request);
    execFileSync(binary, [dir], { stdio: ['ignore', 'ignore', 'inherit'] });
    const {
      profile: p,
      snapshots,
      events,
      diagnostics,
    } = JSON.parse(await readFile(join(dir, 'result.json'), 'utf8'));
    assert.deepEqual(diagnostics, []);
    assert.equal(p.backend, 'Metal');
    assert.equal(snapshots.at(-1).tick, ticks);
    const frame = hash(await readFile(join(dir, 'frame.rgba')));
    const checks = {
      snapshots,
      events,
      checkpoints: p.checkpoints,
      draws: p.draws,
      triangles: p.triangles,
      frame,
    };
    expected ??= checks;
    assert.deepEqual(checks, expected);
    for (const key of ['cpuMs', 'queueMs', 'matrixMs']) p[key] = { samples: p[key] };
    const { completedFps, cpuMs, fullMs, matrixMs, callbackMs, adapter } = measure(p, ticks);
    const { matrixNodes, matrixChecks, matrixScanned, matrixUpdates, matrixEdits } = p.lastFrame;
    const last = { matrixNodes, matrixChecks, matrixScanned, matrixUpdates, matrixEdits };
    report.runs.push({
      label,
      agent: hash(await readFile(binary)),
      frame,
      adapter,
      completedFps,
      cpuMs,
      fullMs,
      matrixMs,
      callbackMs,
      last,
    });
    console.log(label, completedFps, fullMs.median, matrixMs.mean, last);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
await mkdir(out, { recursive: true });
await writeFile(join(out, 'scene-native.json'), JSON.stringify(report, null, 2) + '\n');
