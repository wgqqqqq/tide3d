// Run the independent author's inputs as-is. Cover both choices, failure,
// and an in-process restart. No engine-side state injection or pixel mocks.
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { build, engineId, run } from '../../agent/host.mjs';
import { compareCheckpoints } from '../../agent/replay.mjs';
import { launch } from '../../compare/browser.mjs';
import { pixels } from '../../agent/pixels.mjs';
import { difference, summary } from '../../compare/frame-metrics.mjs';

const dir = 'examples/orbit-foundry';
const out = process.argv[2] || 'target/r57/orbit-replay';
await mkdir(out, { recursive: true });
const { bundle, buildId } = await build(join(dir, 'main.ts'));
const report = { engineId: engineId(), buildId, routes: {} };
const shots = [];
const routes = [
  ['replay', 392, [100, 160, 210, 217, 260, 320, 339, 340, 380]],
  ['repair', 482, [161, 201, 250, 251, 300, 350, 410, 470]],
  ['timeout', 1811, [42, 1799, 1800, 1810]],
];
function verify(route, checkpoints) {
  const at = Object.fromEntries(
    checkpoints.map(({ tick, state }) => [tick, state.components.orbit]),
  );
  if (route === 'timeout') {
    assert.equal(at[42].delivered.length, 0);
    assert.equal(at[1799].ticksLeft, 1);
    assert.equal(at[1800].phase, 'lost');
    assert.equal(at[1810].phase, 'ready');
    assert.equal(at[1810].ticksLeft, 1800);
    return at;
  }
  if (route === 'replay') {
    for (const [i, t] of [100, 210, 320].entries()) assert.equal(at[t].cargo, i);
    assert.deepEqual([at[217].surges, at[339].surges, at[340].fault], [1, 2, 0]);
    assert.deepEqual([at[380].hits, at[380].ticksLeft, at[380].fixed], [3, 520, false]);
  } else {
    assert.deepEqual([at[161].repair, at[201].repair, at[250].repair], [89, 49, 0]);
    assert.equal(at[161].z, at[250].z);
    assert.ok(at[251].z < at[250].z);
    assert.deepEqual([at[470].hits, at[470].ticksLeft, at[470].fixed], [1, 1150, true]);
  }
  const last = at[route === 'replay' ? 380 : 470];
  assert.equal(last.phase, 'won');
  assert.deepEqual(last.delivered, [0, 1, 2]);
  return at;
}
for (const [name, ticks, levelTicks] of routes) {
  const { events } = JSON.parse(await readFile(join(dir, name + '.json')));
  const route = (report.routes[name] = { ticks, hosts: {} });
  const captures = {};
  for (const host of ['macos', 'web']) {
    const {
      profile: p,
      diagnostics,
      png,
    } = await run({
      bundle,
      host,
      seed: 42,
      events,
      ticks,
      frames: ticks,
      levelTicks,
      headless: false,
      capture: true,
    });
    assert.deepEqual(diagnostics, []);
    assert.equal(p.cpuMs.samples.length, ticks);
    assert.equal(p.backend, host === 'macos' ? 'Metal' : 'WebGPU');
    // Bloom draws the world, extracts highlights, blurs twice and resolves
    // with the HUD. A direct render can match gameplay while skipping all four.
    assert.equal(p.passes.length, ticks);
    assert.ok(p.passes.every(count => count === 5));
    assert.equal(p.firstFrame.samples, 4);
    assert.equal(p.lastFrame.samples, 4);
    assert.ok(p.lastFrame.draws && p.lastFrame.triangles);
    const state = verify(name, p.checkpoints);
    if (route.state) route.drift = compareCheckpoints(state, route.state);
    else route.state = state;
    route.hosts[host] = {
      backend: p.backend,
      frames: p.frames,
      passesPerFrame: p.passes[0],
      cameraSamples: p.lastFrame.samples,
      cpu: summary(p.cpuMs.samples),
      completion: summary(p.queueMs.samples),
      draws: p.lastFrame.draws,
      triangles: p.lastFrame.triangles,
    };
    await writeFile(join(out, host + '-' + name + '.png'), png);
    captures[host] = png;
    console.log(host, name, p.frames, p.lastFrame.draws);
  }
  shots.push([route, captures]);
}
const browser = await launch();
try {
  const page = await browser.newPage();
  for (const [route, captures] of shots) {
    const diff = difference(await pixels(page, captures.web), await pixels(page, captures.macos));
    route.image = diff;
    assert.ok(diff.mae < 3, JSON.stringify(diff));
  }
} finally {
  await browser.close();
}
assert.equal(report.engineId, engineId());
await writeFile(join(out, 'summary.json'), JSON.stringify(report, null, 2) + '\n');
