// Alpha-3 Scale Ladder Benchmark (2,000 -> 5,000 -> 8,000 -> 10,000 active agents)
// on `examples/harbor-10k/main.ts` across both macOS Metal and Chrome WebGPU.
// Freezes 20% vehicles / 80% pedestrians ratio, 576 BC7 buildings (2-tier HLOD),
// camera path, road closure, intervention, 60Hz ticks, and cross-process save/reload.
import assert from 'node:assert/strict';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { build, engineId, run } from '../../agent/host.mjs';

const out = resolve(process.argv[2] || 'target/alpha-3/scale-ladder');
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });

const tiers = [2000, 5000, 8000, 10000];
const { bundle: baseBundle, buildId } = await build('examples/harbor-10k/main.ts');

function ladderEvents() {
  const events = [];
  const tap = (action, start, end = start + 1) => {
    events.push({ tick: start, action, pressed: true }, { tick: end, action, pressed: false });
  };
  tap('intervene', 15);
  tap('closeMain', 40);
  // 4 cross-cell sweeps across x = -96m..+96m (speed 1.2m/tick -> 80 ticks/leg)
  let t = 60;
  for (let i = 0; i < 4; i++) {
    tap('right', t, t + 65);
    t += 70;
    tap('left', t, t + 65);
    t += 70;
  }
  tap('closeMain', 360);
  tap('intervene', 420);
  tap('save', 500);
  return events.sort((a, b) => a.tick - b.tick);
}

const pct = (samples, p) => {
  const s = [...samples].sort((a, b) => a - b);
  return +s[Math.min(s.length - 1, Math.floor(s.length * p))].toFixed(3);
};

const totalTicks = 640;
const stepsPerFrame = 4; // 160 rendered frames per tier per host
const events = ladderEvents();

const report = {
  engineId: engineId(),
  buildId,
  resolution: '640x400',
  buildings: 576,
  hlodTiers: 2,
  tiers: {},
};

for (const tier of tiers) {
  const bundle = Buffer.concat([
    Buffer.from(`globalThis.__tideScaleTier=${tier};\n`, 'utf8'),
    baseBundle,
  ]);
  const tierReport = {};
  for (const host of ['macos', 'web']) {
    const res = await run({
      bundle,
      host,
      seed: 42,
      headless: false,
      capture: tier === 10000,
      events,
      ticks: totalTicks,
      frames: totalTicks / stepsPerFrame,
      stepsPerFrame,
      levelTicks: [20, 500, totalTicks],
      saveSlot: `harbor-10k-${tier}.v1`,
    });
    assert.deepEqual(res.diagnostics, [], `${host} tier ${tier} diagnostics`);
    const [cpStart, , cpEnd] = res.profile.checkpoints.map((c) => c.state.components.port);
    assert.equal(cpStart.totalAgents, tier);
    assert.ok(cpStart.visibleNearby >= 200, `${host} tier ${tier} expected >=200 visible, got ${cpStart.visibleNearby}`);
    assert.ok(cpStart.interactiveCount >= 20, `${host} tier ${tier} expected >=20 interactive, got ${cpStart.interactiveCount}`);
    assert.equal(cpEnd.vehicleStats.violations, 0);
    assert.equal(cpEnd.walkerStats.violations, 0);
    assert.equal(cpEnd.buildings.stream.cleanupErrors, 0);
    assert.equal(cpEnd.state.interventions, 2);
    assert.equal(cpEnd.stock, Number(!!cpEnd.arrival));

    const steadyCpu = res.profile.cpuMs.samples.slice(5);
    const steadyQueue = res.profile.queueMs.samples.slice(5);

    // Cross-process save/reload verification on the 10,000-agent tier!
    let saveReloadMatch = null;
    if (tier === 10000) {
      await writeFile(join(out, `${host}-10k.png`), res.png);
      const firstHalf = await run({
        bundle,
        host,
        seed: 42,
        headless: false,
        events: events.filter((e) => e.tick <= 500),
        ticks: 500,
        frames: 20,
        stepsPerFrame: 25,
        levelTicks: [500],
        saveSlot: `harbor-10k-${tier}.v1`,
      });
      const resumed = await run({
        bundle,
        host,
        seed: 42,
        headless: false,
        events: events.filter((e) => e.tick > 500).map((e) => ({ ...e, tick: e.tick - 500 })),
        ticks: totalTicks - 500,
        frames: 14,
        stepsPerFrame: 10,
        levelTicks: [totalTicks - 500],
        saveSlot: `harbor-10k-${tier}.v1`,
        saveText: firstHalf.profile.saveText,
      });
      const resEnd = resumed.profile.checkpoints.at(-1).state.components.port;
      assert.equal(resEnd.tick, cpEnd.tick);
      assert.equal(resEnd.stock, cpEnd.stock);
      assert.equal(resEnd.freight.key, 'freight-0');
      assert.equal(resEnd.state.interventions, cpEnd.state.interventions);
      saveReloadMatch = true;
    }

    tierReport[host] = {
      backend: res.profile.backend,
      draws: res.profile.lastFrame.draws,
      triangles: res.profile.lastFrame.triangles,
      visibleNearby: cpStart.visibleNearby,
      interactiveCount: cpStart.interactiveCount,
      nearCells: cpEnd.buildings.nearCells,
      farCells: cpEnd.buildings.farCells,
      cpuMs: {
        p50: pct(steadyCpu, 0.5),
        p95: pct(steadyCpu, 0.95),
        max: +Math.max(...steadyCpu).toFixed(3),
      },
      queueMs: {
        p50: pct(steadyQueue, 0.5),
        p95: pct(steadyQueue, 0.95),
        max: +Math.max(...steadyQueue).toFixed(3),
      },
      ...(saveReloadMatch !== null ? { saveReloadMatch } : {}),
    };
  }
  report.tiers[tier] = tierReport;
}

await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
console.log('Alpha-3 Scale Ladder (2k -> 5k -> 8k -> 10k active agents) PASSED:');
console.log(JSON.stringify(report.tiers, null, 2));
