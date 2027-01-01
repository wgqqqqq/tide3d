// 20 out-and-back camera trips in the production cinematic preset. Compare
// only the static detail builder with a previous revision when requested.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { run, engineId } from '../../agent/host.mjs';
import { bundleGame } from '../native/game-bundle.mjs';
import { stageAssetPack } from '../native/asset-pack.mjs';
import { events as mission } from './harbor/mission.mjs';
import { sameState, sha } from './harbor/audit.mjs';

const { values } = parseArgs({
  options: { baseline: { type: 'string' }, shapes: { type: 'boolean' } },
});
const fixture = await bundleGame('tools/three/reference/harbor/detail-check.js');
Function(fixture.bundle.toString())();
const details = globalThis.harborDetails(assert);
delete globalThis.harborDetails;
console.log('Static detail check', details);
if (values.shapes) process.exit(0);

const entry = 'examples/tide-harbor/main.ts';
const out = resolve('target/beta-4/stream');
const assetDir = join(out, 'assets');
await mkdir(assetDir, { recursive: true });
const { manifest } = await stageAssetPack(entry, assetDir);
const build = (plugins = []) =>
  bundleGame(entry, {
    before: ['tools/agent/seed.js'],
    after: ['tools/agent/driver.js'],
    plugins,
  });
const current = await build();
const bundles = {};
if (values.baseline) {
  const ref = values.baseline;
  assert.match(ref, /^[0-9a-f]{7,40}$/);
  const path = 'examples/tide-harbor/details.ts';
  const contents = execFileSync('git', ['show', ref + ':' + path], { encoding: 'utf8' });
  bundles.previous = await build([
    {
      name: 'baseline-details',
      setup(api) {
        api.onLoad({ filter: /\/tide-harbor\/details\.ts$/ }, ({ path: file }) => {
          assert.equal(file, resolve(path));
          return { loader: 'ts', contents };
        });
      },
    },
  ]);
  assert.notEqual(bundles.previous.buildId, current.buildId, 'Baseline has the same builder');
}
bundles.current = current;

const press = (action, tick) => [
  { action, tick, pressed: true },
  { action, tick: tick + 1, pressed: false },
];
const flips = [300, 350, ...Array.from({ length: 38 }, (_, i) => 370 + 8 * i)];
const restart = flips.at(-1) + 12;
const frames = restart + 30;
const config = {
  assetDir,
  seed: 42,
  ticks: frames,
  frames,
  trace: true,
  stepsPerFrame: 1,
  events: [
    ...mission.filter((e) => e.tick <= 351),
    ...flips.slice(2).flatMap((tick) => press('track', tick)),
    ...press('restart', restart),
  ],
};
const shots = [120, 245, 300, 325, 350, 361, 458, 562, restart - 1, frames];
const record = (name, data) =>
  writeFile(join(out, name + '.json'), JSON.stringify(data, null, 2) + '\n');
const active = (a) => a.slice(100, restart - 1);
function stats(profiles) {
  const group = (samples) => {
    const s = samples.toSorted((a, b) => a - b);
    assert.ok(s.length && s.every((v) => Number.isFinite(v) && v >= 0));
    const rank = (q) => +s[Math.ceil(s.length * q) - 1].toFixed(3);
    return { count: s.length, p50: rank(0.5), p95: rank(0.95), p99: rank(0.99), max: rank(1) };
  };
  const summarize = (pick) =>
    Object.fromEntries(
      ['stepMs', 'cpuMs', 'queueMs'].map((k) => [k, group(profiles.flatMap((p) => pick(p[k])))]),
    );
  return {
    active: summarize(active),
    steady: summarize((list) => list.slice(100, 230)),
    transitions: summarize((list) => flips.map((t) => list[t - 1])),
    restart: summarize((list) => [list[restart - 1]]),
  };
}
const report = {
  engine: engineId(),
  entry,
  manifest,
  details,
  baseline: values.baseline,
  flips,
  restart,
  builds: Object.fromEntries(Object.entries(bundles).map(([k, v]) => [k, v.buildId])),
  hosts: {},
};

let metal;
for (const host of ['macos', 'web']) {
  let reference;
  const names = Object.keys(bundles);
  const trials = Object.fromEntries(names.map((k) => [k, []]));
  async function measure(name, round) {
    const proof = round === 0;
    const label = host + '-' + name + '-' + (proof ? 'proof' : round);
    console.log(label);
    const result = await run({
      host,
      bundle: bundles[name].bundle,
      ...config,
      ...(proof && {
        sampleFrames: shots,
        levelTicks: [...flips, restart - 1, restart, frames],
      }),
    });
    assert.deepEqual(result.diagnostics, []);
    const p = result.profile;
    assert.equal(p.frames, frames);
    assert.equal(p.backend, host === 'macos' ? 'Metal' : 'WebGPU');
    const data = {
      adapter: p.adapter,
      backend: p.backend,
      stepMs: p.stepMs,
      cpuMs: p.cpuMs.samples,
      queueMs: p.queueMs.samples,
      triangles: p.triangles,
      passes: p.passes,
      draws: p.draws,
    };
    for (const k of ['stepMs', 'cpuMs', 'queueMs', 'triangles', 'passes', 'draws'])
      assert.equal(data[k].length, frames, k);
    if (proof) {
      data.states = p.checkpoints.map((c) => c.state.components.harbor);
      assert.equal(data.states.length, 43);
      for (const [i, tick] of flips.entries()) {
        const h = data.states[i],
          prev = data.states[i - 1];
        assert.equal(h.tick, tick);
        assert.equal(h.violations, 0);
        assert.equal(h.manifest.key, 'veh-0259');
        assert.equal(h.state.tracking, i % 2 === 0);
        assert.equal(h.city.residentBuildings, 380);
        assert.equal(h.city.cleanupErrors, 0);
        assert.deepEqual(h.city.failures, []);
        assert.deepEqual(h.landmarks.stream.failures, []);
        if (prev) assert.notDeepEqual(h.city.nearKeys, prev.city.nearKeys);
        if (i > 1 && i % 2) assert.deepEqual(h.city.nearKeys, data.states[1].city.nearKeys);
      }
      const final = data.states.at(-1);
      assert.equal(final.tick, 30);
      assert.equal(final.manifest.key, 'oil-001');
      assert.deepEqual(final.landmarks.resident, ['west-pier-refinery']);
      assert.equal(result.samples.length, shots.length);
      data.images = result.samples.map(sha);
      for (const [i, tick] of shots.entries())
        await writeFile(join(out, host + '-' + name + '-' + tick + '.png'), result.samples[i]);
      if (reference) {
        sameState(reference.states, data.states);
        assert.deepEqual(data.images, reference.images);
      }
      if (name === 'current') {
        if (host === 'macos') metal = data.states;
        else sameState(metal, data.states, 'host');
      }
    } else trials[name].push(data);
    await record(label, data);
    if (!reference) {
      reference = data;
      return;
    }
    assert.equal(data.adapter, reference.adapter);
    // Initial and restarted GLBs can finish on different warmup frames.
    // Keep the raw counters. Require exact equivalence on every active frame.
    for (const k of ['triangles', 'draws', 'passes'])
      assert.deepEqual(active(data[k]), active(reference[k]), label + ' ' + k);
  }
  for (const name of names) await measure(name, 0);
  if (values.baseline) {
    for (let round = 1; round <= 4; round++)
      for (const name of round % 2 ? names : names.toReversed()) await measure(name, round);
  }
  report.hosts[host] = { backend: reference.backend, adapter: reference.adapter };
  if (values.baseline)
    for (const name of names) {
      const summary = stats(trials[name]);
      report.hosts[host][name] = summary;
      console.log(host, name, summary.transitions);
    }
}
assert.equal(engineId(), report.engine);
await record('report', report);
