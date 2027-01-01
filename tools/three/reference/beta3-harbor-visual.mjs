// Same game, ticks, cameras and simulation. Negative controls are separate
// test bundles. No debug switch or screenshot override in the player build.
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { build, engineId, run } from '../../agent/host.mjs';
import { summary } from '../../compare/frame-metrics.mjs';
import { stageAssetPack } from '../native/asset-pack.mjs';
import { bundleGame } from '../native/game-bundle.mjs';
import { decodePngRgb } from './harbor/pixels.mjs';

const entry = 'examples/tide-harbor/main.ts';
const args = process.argv.slice(2);
const out = resolve(args.find((a) => !a.startsWith('--')) ?? 'target/beta-3/visual');
await mkdir(out, { recursive: true });
const assetDir = join(out, 'assets');
await mkdir(assetDir, { recursive: true });
await stageAssetPack(entry, assetDir);
const base = await build(entry);
const report = { engine: engineId(), build: base.buildId, hosts: {} };
const overrides = {
  still: ['dusk', /phase\.value\s*=\s*time\s*\*\s*1\.38;/g, 'phase.value = 0;'],
  dull: ['dusk', /planarReflectionNode:\s*N.float\(0\.96\)/g, 'planarReflectionNode: N.float(0)'],
  clear: ['dusk', /composer\.addPass\(mist\);/g, 'mist.enabled = false; composer.addPass(mist);'],
  locked: ['stride', /const swing = N\.sin\(phase\);/g, 'const swing = N.float(0);'],
  separate: ['dusk', /packDepth:\s*true/g, 'packDepth: false'],
  uncropped: ['main', /rig\.drawWindow\(aspect\)/g, 'null'],
};

async function control([file, re, text]) {
  const path = resolve('examples/tide-harbor', file + '.ts');
  const src = await readFile(path, 'utf8');
  assert.equal(
    [...src.matchAll(re)].length,
    1,
    'negative control no longer unique: ' + file + ' ' + re,
  );
  const plugin = {
    name: 'harbor-control',
    setup(api) {
      api.onLoad({ filter: /\.ts$/ }, (args) => {
        if (args.path === path) return { contents: src.replace(re, text), loader: 'ts' };
      });
    },
  };
  return bundleGame(entry, {
    before: ['tools/agent/seed.js'],
    after: ['tools/agent/driver.js'],
    plugins: [plugin],
  });
}

function diff(a, b, box = [0, 0, 640, 400]) {
  const [x0, y0, x1, y1] = box;
  let changed = 0,
    sum = 0,
    peak = 0;
  for (let y = y0; y < y1; y++)
    for (let x = x0; x < x1; x++) {
      const i = y * 640 + x;
      let high = 0;
      for (let c = 0; c < 3; c++) {
        const d = Math.abs(a.pixels[i * a.bpp + c] - b.pixels[i * b.bpp + c]);
        sum += d;
        high = Math.max(high, d);
      }
      if (high >= 8) changed++;
      peak = Math.max(peak, high);
    }
  return { changed, peak, mae: sum / (3 * (x1 - x0) * (y1 - y0)) };
}

const press = (action, tick, end = tick + 1) => [
  { action, tick, pressed: true },
  { action, tick: end, pressed: false },
];
const events = [
  ...press('right', 2, 94),
  ...press('view', 140),
  ...press('view', 210),
  ...press('view', 290),
];
const points = [50, 120, 139, 140, 141, 200, 280, 360];
const shots = [50, 120, 200, 280, 360];
const controls = {};
for (const [name, change] of Object.entries(overrides)) controls[name] = await control(change);

for (const host of ['macos', 'web']) {
  async function capture(name, source, ids = false) {
    const bundle = ids
      ? Buffer.concat([Buffer.from('globalThis.__tideIdPass=true;\n'), source.bundle])
      : source.bundle;
    const { profile, diagnostics, samples } = await run({
      host,
      bundle,
      assetDir,
      seed: 42,
      events,
      headless: false,
      ticks: 360,
      frames: 36,
      stepsPerFrame: 10,
      levelTicks: points,
      sampleFrames: shots.map((tick) => tick / 10),
    });
    assert.deepEqual(diagnostics, []);
    if (!ids) assert.equal(profile.passes.length, 36);
    assert.equal(profile.backend, host === 'macos' ? 'Metal' : 'WebGPU');
    assert.equal(samples.length, shots.length);
    const images = {};
    for (const [i, png] of samples.entries()) {
      const tick = shots[i];
      const image = decodePngRgb(png);
      assert.deepEqual([image.width, image.height], [640, 400]);
      images[tick] = image;
      await writeFile(join(out, host + '-' + name + '-' + tick + '.png'), png);
    }
    const states = profile.checkpoints.map((c) => c.state.components.harbor);
    assert.deepEqual(
      states.map((s) => s.tick),
      points,
    );
    for (const state of states) {
      assert.equal(state.violations, 0);
      assert.deepEqual(state.city.failures, []);
      assert.deepEqual(state.landmarks.stream.failures, []);
    }
    const proof = states.map(({ state, stocks, manifest, selectedPose, camera, pedestrians }) => ({
      state,
      stocks,
      manifest,
      selectedPose,
      camera,
      trips: pedestrians.trips,
      moving: pedestrians.moving,
    }));
    return { images, states, proof, passes: profile.passes };
  }

  const normal = await capture('normal', base);
  const ids = await capture('ids', base, true);
  assert.deepEqual(ids.proof, normal.proof);
  const [moving, settled, before, first, second, street, quay, back] = normal.states;
  assert.ok(moving.camera.position[0] < moving.focus[0] - 1);
  assert.ok(Math.abs(settled.camera.position[0] - settled.focus[0]) < 0.1);
  assert.deepEqual(
    [street.camera.view, quay.camera.view, back.camera.view],
    ['STREET', 'QUAY', 'MAP'],
  );
  assert.ok(
    before.camera.position[1] > first.camera.position[1] &&
      first.camera.position[1] > second.camera.position[1] &&
      second.camera.position[1] > street.camera.position[1],
  );
  assert.ok(Math.abs(back.camera.position[1] - 55) < 0.1);
  assert.ok(moving.pedestrians.drawn < 1000 && street.pedestrians.drawn > 9000);
  const row = (report.hosts[host] = {});
  for (const [name, source] of Object.entries(controls)) {
    assert.notEqual(source.buildId, base.buildId);
    const other = await capture(name, source);
    assert.deepEqual(other.proof, normal.proof);
    const r = (row[name] = {});
    for (const tick of shots) {
      const a = normal.images[tick],
        b = other.images[tick];
      r[tick] = diff(a, b);
      assert.equal(diff(a, b, [65, 18, 295, 66]).peak, 0, 'freight HUD changed in ' + name);
    }
    if (name === 'uncropped') {
      assert.ok(other.states.every((s) => s.pedestrians.drawn === 9520));
      for (const tick of shots) assert.equal(r[tick].peak, 0, host + ' clipped people at ' + tick);
    } else if (name === 'separate') {
      assert.ok(normal.passes.every((p, i) => p + 1 === other.passes[i]));
      for (const tick of shots) assert.ok(r[tick].mae < 0.05);
    } else if (name === 'locked') {
      const fixed = await capture('ids-still', source, true);
      assert.deepEqual(fixed.proof, ids.proof);
      r.idMotion = diff(ids.images[200], fixed.images[200]);
      assert.ok(r[200].changed > 100 && r.idMotion.changed > 100);
    } else if (name === 'clear') {
      assert.ok(r[280].changed > 10000);
    } else {
      r.sea = diff(normal.images[280], other.images[280], [0, 280, 640, 400]);
      assert.equal(diff(normal.images[280], other.images[280], [0, 0, 640, 180]).peak, 0);
      assert.ok(r.sea.changed > 1000, host + ' ' + name + ' ' + JSON.stringify(r.sea));
    }
    console.log(host, name, r.idMotion ?? r.sea ?? r[280]);
  }
  if (args.includes('--profile')) {
    // Time separately from image readbacks, agent inspections and the ID pass.
    // Mirror the order to avoid giving the final version all the warm runs.
    const variants = { normal: base, uncropped: controls.uncropped, separate: controls.separate };
    const order = Object.keys(variants);
    row.timings = [];
    for (const name of [...order, ...order.toReversed()]) {
      const { profile, diagnostics } = await run({
        host,
        bundle: variants[name].bundle,
        assetDir,
        seed: 42,
        events: [...press('right', 2, 94), ...press('pick', 100)],
        headless: false,
        ticks: 160,
        frames: 160,
        stepsPerFrame: 1,
      });
      assert.deepEqual(diagnostics, []);
      assert.equal(profile.backend, host === 'macos' ? 'Metal' : 'WebGPU');
      assert.equal(profile.cpuMs.samples.length, 160);
      assert.equal(profile.queueMs.samples.length, 160);
      const entry = {
        name,
        build: variants[name].buildId,
        samples: [106, 160],
        triangles: profile.lastFrame.triangles,
        draws: profile.lastFrame.draws,
        cpuMs: summary(profile.cpuMs.samples.slice(105)),
        queueMs: summary(profile.queueMs.samples.slice(105)),
      };
      row.timings.push(entry);
      console.log(host, name, entry);
    }
    assert.ok(row.timings[0].triangles > 0 && row.timings[0].draws > 0);
    for (const r of row.timings.slice(1)) {
      if (r.name === 'normal') assert.equal(r.triangles, row.timings[0].triangles);
      else assert.ok(r.triangles > row.timings[0].triangles);
    }
  }
}
await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
