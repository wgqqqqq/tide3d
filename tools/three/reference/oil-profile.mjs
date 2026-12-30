// Hold gameplay, density, camera, assets, rendering settings and timestep fixed.
// Switch only public SDK options. Use [output] [--unpaced] [--reverse].
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { bundleGame } from '../native/game-bundle.mjs';
import { build, run, engineId } from '../../agent/host.mjs';
import { measure } from '../../agent/replay.mjs';
import { launch } from '../../compare/browser.mjs';
import { difference, summary } from '../../compare/frame-metrics.mjs';
import { pixels } from '../../agent/pixels.mjs';

const out = process.argv[2] || 'target/r54/profile';
await mkdir(out, { recursive: true });
const entry = 'examples/last-oil/main.ts';
const paced = !process.argv.includes('--unpaced');
const ticks = paced ? 240 : 600;
const modes = ['sync', 'bind', 'compiled'];
if (process.argv.includes('--reverse')) modes.reverse();
const report = { engineId: engineId(), ticks, paced, modes, results: {}, images: {} };
const shots = new Map();
let expected;

for (const mode of modes) {
  const bound = mode !== 'sync';
  const { bundle, buildId } =
    mode === 'compiled'
      ? await build(entry)
      : await bundleGame(entry, {
          before: ['tools/agent/seed.js'],
          after: ['tools/agent/driver.js'],
          plugins: [
            {
              name: 'compare-instance-paths',
              setup(api) {
                api.onLoad({ filter: /[/\\]last-oil[/\\]render\.ts$/ }, () => ({
                  contents: 'export const bind = ' + bound + ', bakeColors = false;',
                  loader: 'ts',
                }));
              },
            },
          ],
        });
  for (const host of ['macos', 'web']) {
    const name = host + '-' + mode;
    const {
      profile: p,
      png,
      diagnostics,
    } = await run({
      host,
      bundle,
      seed: 42,
      events: [],
      frames: ticks,
      ticks,
      levelTicks: [ticks],
      headless: false,
      capture: true,
      paced,
      renderPhases: paced,
    });
    assert.deepEqual(diagnostics, []);
    const market = p.checkpoints[0].state.components.watch.market;
    assert.equal(market.tick, ticks);
    assert.equal(market.visible, 1000);
    assert.equal(market.floor, 1);
    assert.equal(market.violations, 0);
    assert.equal(market.poseBytes, bound ? 0 : 64000);
    if (bound) assert.deepEqual(p.boundInstances, { frames: ticks, min: 1000, max: 1000 });
    const { poseBytes, ...state } = market;
    expected ??= state;
    assert.deepEqual(state, expected);
    assert.equal(p.cpuMs.samples.length, ticks);
    assert.equal(p.queueMs.samples.length, ticks);
    const stats = paced
      ? measure(p, ticks)
      : {
          backend: p.backend,
          adapter: p.adapter,
          browser: p.browser,
          frames: p.frames,
          cpuMs: summary(p.cpuMs.samples),
          fullMs: summary(p.queueMs.samples),
          lastDraws: p.lastFrame.draws,
          lastTriangles: p.lastFrame.triangles,
        };
    const bytes = {};
    if (paced)
      for (const key of ['transferBytes', 'instanceBytes']) {
        const rows = p.renderPhases.map((row) => row[key]);
        assert.ok(rows.every(Number.isSafeInteger));
        bytes[key] = {
          total: rows.reduce((s, n) => s + n, 0),
          median: rows.toSorted((a, b) => a - b)[ticks / 2],
        };
      }
    const { transferBytes, instanceBytes, geometryUploads, instances } = p.lastFrame;
    report.results[name] = {
      buildId,
      ...stats,
      bytes,
      market,
      last: { transferBytes, instanceBytes, geometryUploads, instances },
    };
    console.log(
      name,
      stats.cpuMs.median ?? stats.cpuMs.p50,
      stats.fullMs.median ?? stats.fullMs.p50,
      stats.draws?.median ?? stats.lastDraws,
      poseBytes,
      transferBytes,
    );
    await writeFile(join(out, name + '.png'), png);
    shots.set(name, png);
  }
}
const browser = await launch();
try {
  const page = await browser.newPage();
  for (const [name, data] of shots) {
    const control = name.startsWith('web') ? 'web-sync' : 'macos-sync';
    const diff = difference(await pixels(page, shots.get(control)), await pixels(page, data));
    report.images[name] = diff;
    assert.ok(diff.mae < 1, JSON.stringify({ name, diff }));
  }
  report.images.crossHost = difference(
    await pixels(page, shots.get('macos-compiled')),
    await pixels(page, shots.get('web-compiled')),
  );
  assert.ok(report.images.crossHost.mae < 3);
} finally {
  await browser.close();
}
assert.equal(engineId(), report.engineId);
await writeFile(join(out, 'summary.json'), JSON.stringify(report, null, 2) + '\n');
