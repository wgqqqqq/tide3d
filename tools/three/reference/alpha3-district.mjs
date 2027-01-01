// Alpha-3 District Tier verification for `examples/harbor-district/main.ts`:
// 384 textured buildings (BC7 4:1 compressed PBR), 2-tier HLOD (near/far),
// 2,000 active agents (400 vehicles + 1,600 walkers), >=100 visible & >=20 interactive
// at central avenue, 10 cross-cell round trips with zero >100ms stall, and
// cross-process save/reload cargo conservation on both macOS Metal and Chrome WebGPU.
import assert from 'node:assert/strict';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { build, engineId, run } from '../../agent/host.mjs';

const out = resolve(process.argv[2] || 'target/alpha-3/district');
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });

const { bundle, buildId } = await build('examples/harbor-district/main.ts');

// 10 cross-district round trips crossing cell boundaries (48m cells) with
// nearby intervention, road closure toggling, and mid-run save at tick 600.
function districtEvents() {
  const events = [];
  const tap = (action, start, end = start + 1) => {
    events.push({ tick: start, action, pressed: true }, { tick: end, action, pressed: false });
  };
  // Intervene at central intersection while >=100 visible & >=20 interactive
  tap('intervene', 15);
  tap('closeMain', 40);
  // 10 round trips crossing x = -48m .. +48m (speed 1.2m/tick -> 45 ticks each way = 90 ticks/round)
  let t = 60;
  for (let i = 0; i < 10; i++) {
    tap('right', t, t + 45);
    t += 48;
    tap('left', t, t + 45);
    t += 48;
  }
  tap('closeMain', 520); // reopen main avenue
  tap('intervene', 560);
  tap('save', 600);
  tap('save', 1100);
  return events.sort((a, b) => a.tick - b.tick);
}

const pct = (samples, p) => {
  const s = [...samples].sort((a, b) => a - b);
  return +s[Math.min(s.length - 1, Math.floor(s.length * p))].toFixed(3);
};

const totalTicks = 1120;
const stepsPerFrame = 4; // 280 rendered frames across all 10 cross-district round trips
const events = districtEvents();
const report = {
  engineId: engineId(),
  buildId,
  workload: {
    buildings: 384,
    hlodTiers: 2,
    activeAgents: 2000,
    roundTrips: 10,
    resolution: '640x400',
    totalTicks,
    renderedFrames: totalTicks / stepsPerFrame,
  },
  hosts: {},
};

for (const host of ['macos', 'web']) {
  const full = await run({
    bundle,
    host,
    seed: 42,
    headless: false,
    capture: true,
    events,
    ticks: totalTicks,
    frames: totalTicks / stepsPerFrame,
    stepsPerFrame,
    levelTicks: [20, 600, 1120],
    saveSlot: 'harbor-district.v1',
  });
  assert.deepEqual(full.diagnostics, [], `${host} diagnostics`);
  assert.equal(full.profile.backend, host === 'macos' ? 'Metal' : 'WebGPU');

  const [cpStart, cpMid, cpEnd] = full.profile.checkpoints.map((c) => c.state.components.district);
  assert.equal(cpStart.buildings.totalBuildings, 384, `${host} expected 384 buildings`);
  assert.equal(cpStart.buildings.bc7Codec, 'bc7', `${host} expected BC7 4:1 archive`);
  assert.equal(cpStart.totalAgents, 2000, `${host} expected 2,000 active agents`);
  assert.ok(
    cpStart.visibleNearby >= 100,
    `${host} expected >=100 visible nearby agents at central intersection, got ${cpStart.visibleNearby}`,
  );
  assert.ok(
    cpStart.interactiveCount >= 20,
    `${host} expected >=20 interactive nearby agents, got ${cpStart.interactiveCount}`,
  );
  assert.ok(
    cpEnd.buildings.nearCells > 0 && cpEnd.buildings.farCells > 0,
    `${host} expected active 2-tier HLOD (near=${cpEnd.buildings.nearCells}, far=${cpEnd.buildings.farCells})`,
  );
  assert.equal(cpEnd.buildings.stream.cleanupErrors, 0);
  assert.deepEqual(cpEnd.buildings.stream.failures, []);
  assert.equal(cpEnd.vehicleStats.violations, 0);
  assert.equal(cpEnd.walkerStats.violations, 0);
  assert.equal(cpEnd.state.interventions, 2);
  assert.equal(cpEnd.stock, Number(!!cpEnd.arrival), `${host} cargo conservation`);
  assert.ok(cpEnd.buildings.stream.retired > 0, `${host} expected cross-cell retirement during 10 round trips`);

  const cpuSamples = full.profile.cpuMs.samples;
  const queueSamples = full.profile.queueMs.samples;
  // Separate cold first-frame pipeline compilation (frames 0..4) from all 10 cross-district
  // round-trip frames (ticks 60..1120 -> frames 15..279), reporting both honestly.
  const crossingCpu = cpuSamples.slice(5);
  const crossingQueue = queueSamples.slice(5);
  const cpuMax = +Math.max(...crossingCpu).toFixed(3);
  const queueMax = +Math.max(...crossingQueue).toFixed(3);
  assert.ok(cpuMax < 100, `${host} crossing CPU stall exceeded 100ms: ${cpuMax}ms`);
  assert.ok(queueMax < 100, `${host} crossing queue stall exceeded 100ms: ${queueMax}ms`);

  // Cross-process save/reload verification: capture save at tick 600, resume fresh process 600..1120!
  const firstHalf = await run({
    bundle,
    host,
    seed: 42,
    headless: false,
    events: events.filter((e) => e.tick <= 600),
    ticks: 600,
    frames: 20,
    stepsPerFrame: 30,
    levelTicks: [600],
    saveSlot: 'harbor-district.v1',
  });
  const resumed = await run({
    bundle,
    host,
    seed: 42,
    headless: false,
    events: events.filter((e) => e.tick > 600).map((e) => ({ ...e, tick: e.tick - 600 })),
    ticks: totalTicks - 600,
    frames: 20,
    stepsPerFrame: (totalTicks - 600) / 20,
    levelTicks: [totalTicks - 600],
    saveSlot: 'harbor-district.v1',
    saveText: firstHalf.profile.saveText,
  });
  const resEnd = resumed.profile.checkpoints.at(-1).state.components.district;
  assert.equal(resEnd.tick, cpEnd.tick, `${host} resumed tick must match continuous run`);
  assert.equal(resEnd.stock, cpEnd.stock, `${host} resumed stock must match continuous run`);
  assert.equal(resEnd.arrival, cpEnd.arrival, `${host} resumed arrival must match`);
  assert.equal(resEnd.freight.key, 'freight-0');
  assert.equal(resEnd.state.interventions, cpEnd.state.interventions);

  await writeFile(join(out, `${host}-district.png`), full.png);
  report.hosts[host] = {
    backend: full.profile.backend,
    adapter: full.profile.adapter,
    draws: full.profile.lastFrame.draws,
    triangles: full.profile.lastFrame.triangles,
    visibleNearby: cpStart.visibleNearby,
    interactiveCount: cpStart.interactiveCount,
    nearCells: cpEnd.buildings.nearCells,
    farCells: cpEnd.buildings.farCells,
    residentBuildingsEnd: cpEnd.buildings.residentBuildings,
    retiredCells: cpEnd.buildings.stream.retired,
    bc7ArchiveBytes: cpStart.buildings.bc7ArchiveBytes,
    firstFrameMs: {
      cpu: +cpuSamples[0].toFixed(3),
      queue: +queueSamples[0].toFixed(3),
    },
    cpuMs: {
      p50: pct(crossingCpu, 0.5),
      p95: pct(crossingCpu, 0.95),
      p99: pct(crossingCpu, 0.99),
      max: cpuMax,
    },
    queueMs: {
      p50: pct(crossingQueue, 0.5),
      p95: pct(crossingQueue, 0.95),
      p99: pct(crossingQueue, 0.99),
      max: queueMax,
    },
    saveReloadMatch: true,
    midTick: cpMid.tick,
  };
}

await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
console.log('Alpha-3 District Tier (384 buildings, 2-tier HLOD, 2,000 agents) PASSED:');
console.log(JSON.stringify(report.hosts, null, 2));
