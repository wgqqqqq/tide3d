// Compare the exact same panoramic camera, cells and gameplay. No timing
// comparison here: this is a two-frame geometry and residency probe.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { load } from '../../agent/archive.mjs';
import { engineId, run } from '../../agent/host.mjs';
import { bundleGame } from '../native/game-bundle.mjs';
import { launch } from '../../compare/browser.mjs';
import { difference } from '../../compare/frame-metrics.mjs';
import { pixels } from '../../agent/pixels.mjs';

const out = process.argv[2] || 'target/r52/harbor';
const summary = JSON.parse(await readFile(join(out, 'summary.json')));
const { bundle, record } = await load(process.cwd(), summary.logic.runId);
assert.equal(summary.buildId, record.buildId);
assert.equal(summary.engineId, engineId());
const driver = { before: ['tools/agent/seed.js'], after: ['tools/agent/driver.js'] };
assert.equal((await bundleGame(summary.entry, driver)).buildId, summary.buildId);
const control = await bundleGame(summary.entry, {
  ...driver,
  before: [...driver.before, 'tools/three/reference/detail-probe.js'],
});
const events = [
  { tick: 1, action: 'wide', pressed: true },
  { tick: 2, action: 'wide', pressed: false },
];
const report = {
  buildId: summary.buildId,
  controlBuildId: control.buildId,
  engineId: summary.engineId,
  tick: 2,
  seed: summary.seed,
  hosts: {},
};
const images = {};
let reference;
for (const host of ['web', 'macos']) {
  const stats = {};
  for (const [kind, program] of [['near', control.bundle], ['far', bundle]]) {
    const { profile, diagnostics, png } = await run({
      bundle: program, seed: summary.seed, events, ticks: 2, frames: 2, levelTicks: [2],
      host, headless: false, paced: true, capture: true,
    });
    assert.deepEqual(diagnostics, []);
    assert.equal(profile.backend, host === 'web' ? 'WebGPU' : 'Metal');
    const { harbor, promenade, districts } = profile.checkpoints[0].state.components;
    assert(harbor.wide);
    assert.equal(promenade.walkers.length, 97);
    if (!reference) reference = { harbor, promenade };
    assert.deepEqual({ harbor, promenade }, reference);
    assert.deepEqual(districts[kind], ['-1,0', '0,0', '1,0']);
    const sum = (key) => districts.clusters.reduce((n, c) => n + c[key], 0);
    stats[kind] = {
      parts: sum('parts'),
      drawables: sum('drawables'),
      cellTriangles: sum('triangles'),
      draws: profile.draws[1],
      triangles: profile.triangles[1],
      residency: profile.residency[0],
    };
    const name = kind + '-' + host;
    images[name] = png;
    await writeFile(join(out, name + '.png'), png);
  }
  assert.equal(stats.near.parts, stats.far.parts);
  assert.equal(stats.far.drawables, 3);
  assert(stats.far.draws < stats.near.draws);
  assert(stats.far.triangles < stats.near.triangles);
  assert(stats.far.residency.geometryBytes < stats.near.residency.geometryBytes);
  report.hosts[host] = stats;
}

const browser = await launch();
try {
  const page = await browser.newPage();
  for (const key of Object.keys(images)) images[key] = await pixels(page, images[key]);
  for (const [host, stats] of Object.entries(report.hosts))
    stats.difference = difference(images['near-' + host], images['far-' + host]);
  for (const key of ['near', 'far'])
    report[key] = difference(images[key + '-web'], images[key + '-macos']);
} finally {
  await browser.close();
}
await writeFile(join(out, 'detail.json'), JSON.stringify(report, null, 2) + '\n');
console.log(report.hosts);
