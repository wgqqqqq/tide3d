// Compare with and without explicit prewarm, never skip intermediate draws.
// "On demand" uses a new renderer, not necessarily a cold OS driver cache.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { hash, load } from '../../agent/archive.mjs';
import { engineId, run } from '../../agent/host.mjs';
import { measure } from '../../agent/replay.mjs';

const dir = process.argv[2] || 'target/r51/harbor';
const read = async (name) => JSON.parse(await readFile(join(dir, name + '.json'), 'utf8'));
const summary = await read('summary');
const {
  ticks,
  seed,
  buildId,
  gameplay: { arrival },
} = summary;
const { bundle, record } = await load(process.cwd(), summary.logic.runId);
assert.equal(summary.engineId, engineId());
assert.equal(hash(JSON.stringify(record.input)), summary.inputHash);
assert(summary.ok);
const comparison = { buildId, engineId: summary.engineId, ticks, arrival, hosts: {} };

function describe(profile) {
  const { pipelines, fullMs, firstMs, completedFps } = measure(profile, ticks);
  const allocations = profile.rasterPipelineCreations.flatMap((count, i) =>
    count ? [{ tick: i + 1, count }] : [],
  );
  const window = [];
  for (let tick = arrival - 2; tick <= arrival + 2; tick++) {
    const cpu = profile.cpuMs.samples[tick - 1];
    const elapsed = profile.queueMs.samples[tick - 1];
    window.push({
      tick,
      cpuMs: +cpu.toFixed(4),
      fullMs: +elapsed.toFixed(4),
      waitMs: +(elapsed - cpu).toFixed(4),
    });
  }
  return { ...pipelines, allocations, fullMs, firstMs, completedFps, window };
}

// Supply a host as a second argument to reverse the order in a second pair.
// Keep the original readings, including any background load, on disk.
const repeat = process.argv[3];
if (repeat) assert(['macos', 'web'].includes(repeat));
for (const host of repeat ? [repeat] : ['macos', 'web']) {
  const reference = await read(host);
  assert(reference.prewarm?.rasterPipelineCreations > 0, 'rerun harbor-replay with TIDE_PREWARM=1');
  const digest = hash(await readFile(join(dir, host + '-' + ticks + '.png')));
  async function capture(prewarm) {
    const { profile, diagnostics, png } = await run({
      bundle,
      host,
      seed,
      ticks,
      frames: ticks,
      events: record.input.events,
      prewarm,
      capture: true,
      headless: false,
      paced: true,
      levelTicks: reference.checkpoints.map((c) => c.tick),
    });
    assert.deepEqual(diagnostics, []);
    for (const key of ['backend', 'adapter', 'browser', 'checkpoints', 'draws', 'triangles'])
      assert.deepEqual(profile[key], reference[key]);
    assert.equal(hash(png), digest);
    const name = host + (repeat ? '-repeat' : '') + (prewarm ? '-prewarmed' : '-on-demand');
    await writeFile(join(dir, name + '.json'), JSON.stringify(profile) + '\n');
    return describe(profile);
  }
  const onDemand = await capture(false);
  const explicit = repeat ? await capture(true) : describe(reference);
  assert(onDemand.allocations.some((row) => row.tick === arrival));
  assert(explicit.prewarm?.rasterPipelineCreations > 0);
  assert.equal(explicit.laterCreations, 0);
  assert.equal(explicit.lastCount, onDemand.lastCount);
  comparison.hosts[host] = { png: digest, onDemand, explicit };
  console.log(
    host,
    onDemand.allocations,
    explicit.allocations,
    onDemand.window[2],
    explicit.window[2],
  );
}
assert.equal(summary.engineId, engineId());
const name = repeat ? 'pipelines-' + repeat + '-repeat.json' : 'pipelines.json';
await writeFile(join(dir, name), JSON.stringify(comparison, null, 2) + '\n');
