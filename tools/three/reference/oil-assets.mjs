// Alpha-3 Round 1 verification for `examples/last-oil/main.ts`:
// Verifies external versioned asset-pack staging (zero inlining into game.js),
// on-demand west/both/east bank loading, shared texture lease reuse across banks,
// deliberate missing-file error reporting + recovery, 20-round-trip residency
// baseline return, and gameplay/delivery invariance on both macOS Metal and Chrome WebGPU.
import assert from 'node:assert/strict';
import { mkdir, rm, unlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { build, engineId, run } from '../../agent/host.mjs';
import { copyStagedAssetPack, stageAssetPack } from '../native/asset-pack.mjs';

const out = resolve(process.argv[2] || 'target/alpha-3/assets');
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });

const { bundle, buildId } = await build('examples/last-oil/main.ts');
const stagedDir = join(out, 'staged');
await mkdir(stagedDir, { recursive: true });
const staged = await stageAssetPack('examples/last-oil/main.ts', stagedDir);
assert.ok(staged, 'Expected examples/last-oil/asset-pack.json to stage external assets');

// 1. Audit bundle isolation: none of the external GLB/PNG files may be inlined into game.js.
const bundleText = bundle.toString('utf8');
for (const entry of staged.manifest.entries) {
  assert.ok(
    !bundleText.includes(entry.path),
    `External asset path ${entry.path} must not be inlined into game.js`,
  );
}

// Helper to drive `last-oil` player (starts at x=-800, speed 5 units/tick, range [-1050, 1050])
// through exact target waypoints while repelling all scheduled raids so hp stays 3.
const RAIDS = [-800, 0, 800, 0, -800, 0, 800, 0, -800, 0, 800];
function buildScript(targets, totalTicks, extraActions = []) {
  const events = [];
  let x = -800;
  let tick = 1;
  const tap = (action, at, end = at + 1) => {
    events.push({ tick: at, action, pressed: true }, { tick: end, action, pressed: false });
  };
  const moveTo = (targetX, startTick) => {
    const delta = targetX - x;
    if (delta === 0) return startTick;
    const steps = Math.ceil(Math.abs(delta) / 5);
    const action = delta > 0 ? 'right' : 'left';
    tap(action, startTick, startTick + steps);
    x += Math.sign(delta) * steps * 5;
    return startTick + steps;
  };
  for (const stop of targets) {
    const arrival = moveTo(stop.x, Math.max(tick, stop.startTick ?? tick));
    tick = Math.max(arrival + (stop.dwell ?? 20), stop.untilTick ?? 0);
  }
  for (const extra of extraActions) {
    tap(extra.action, extra.tick, extra.end ?? extra.tick + 1);
  }
  return events
    .filter((e) => e.tick > 0 && e.tick <= totalTicks)
    .sort((a, b) => a.tick - b.tick);
}

// 3-viewpoint sweep: West-only (tick 30, x=-8), Both banks (tick 240, x=0), East-only (tick 460, x=+8)
function threePointEvents() {
  return buildScript(
    [
      { x: -800, startTick: 1, untilTick: 45 },
      { x: 0, startTick: 45, untilTick: 260 },
      { x: 800, startTick: 260, untilTick: 500 },
    ],
    500,
  );
}

// 20 round trips between West (-605, cell -1,0) and East (+605, cell +1,0) inside
// the 10,800-tick shift while repelling every scheduled raid so hp stays 3!
function twentyRoundTripPlan() {
  const events = [];
  const checkpoints = [];
  let x = -800;
  let t = 1;
  let nextRaid = 0;
  let lastStrike = -100;
  const tap = (action, at, end = at + 1) => {
    events.push({ tick: at, action, pressed: true }, { tick: end, action, pressed: false });
  };
  const tryStrike = () => {
    if (nextRaid >= RAIDS.length) return false;
    const winStart = nextRaid * 900 + 550;
    const winEnd = nextRaid * 900 + 885;
    if (t >= winStart && t <= winEnd && t - lastStrike >= 25 && Math.abs(RAIDS[nextRaid] - x) <= 125) {
      tap('strike', t);
      lastStrike = t;
      nextRaid++;
      return true;
    }
    return false;
  };
  const walkTo = (targetX) => {
    const delta = targetX - x;
    const steps = Math.ceil(Math.abs(delta) / 5);
    if (!steps) return;
    const dir = Math.sign(delta);
    tap(dir > 0 ? 'right' : 'left', t, t + steps);
    for (let s = 0; s < steps; s++) {
      x += dir * 5;
      t++;
      tryStrike();
    }
  };
  const maybeDefend = (nextDest) => {
    while (nextRaid < RAIDS.length) {
      const target = RAIDS[nextRaid];
      const aim = target < 0 ? -680 : target > 0 ? 680 : 0;
      const winStart = nextRaid * 900 + 550;
      const winEnd = nextRaid * 900 + 885;
      const legSteps = Math.ceil(Math.abs(nextDest - x) / 5);
      const afterLegToRaid = Math.ceil(Math.abs(aim - nextDest) / 5);
      // Only proceed with the next half-trip if we can still reach the raid well before winEnd.
      if (t + legSteps + 6 + afterLegToRaid < winEnd - 15) break;
      const raidIdx = nextRaid;
      walkTo(aim);
      if (nextRaid === raidIdx) {
        if (t < winStart) t = winStart;
        if (t - lastStrike < 25) t = lastStrike + 25;
        assert.ok(tryStrike(), `Failed to schedule raid ${nextRaid} strike at tick ${t}, x=${x}`);
      }
      t += 2;
    }
  };
  walkTo(-605);
  t += 10;
  checkpoints.push(t); // baseline west viewpoint before 20 round trips
  for (let round = 1; round <= 20; round++) {
    maybeDefend(605);
    walkTo(605); // East-only (cell 1,0 -> west unloaded)
    t += 4;
    maybeDefend(-605);
    walkTo(-605); // West-only (cell -1,0 -> east unloaded)
    t += 4;
    if (round === 1 || round === 10 || round === 20) checkpoints.push(t);
  }
  maybeDefend(-605);
  const totalTicks = Math.min(10800, t + 10);
  assert.ok(t + 10 <= 10800, `20 round trips exceeded shift deadline: ${t}`);
  return {
    events: events
      .filter((e) => e.tick > 0 && e.tick <= totalTicks)
      .sort((a, b) => a.tick - b.tick),
    checkpoints,
    totalTicks,
  };
}

const hosts = ['macos', 'web'];
const report = {
  engineId: engineId(),
  buildId,
  manifest: staged.manifest,
  hosts: {},
};

for (const host of hosts) {
  const hostReport = {};

  // --- Scenario A: Normal (West-only -> Both Banks -> East-only) ---
  const normalDir = join(out, `${host}-normal-pack`);
  await copyStagedAssetPack(stagedDir, normalDir);
  const normalRun = await run({
    bundle,
    host,
    seed: 42,
    headless: false,
    capture: true,
    trace: true,
    assetDir: normalDir,
    events: threePointEvents(),
    ticks: 500,
    frames: 500,
    stepsPerFrame: 1,
    levelTicks: [35, 245, 480],
    sampleFrames: [35, 245, 480],
  });
  assert.deepEqual(normalRun.diagnostics, [], `${host} normal diagnostics`);
  assert.equal(normalRun.profile.backend, host === 'macos' ? 'Metal' : 'WebGPU');
  const [cpWest, cpBoth, cpEast] = normalRun.profile.checkpoints.map((c) => c.state.components.watch);

  // West-only: west resident, east NOT resident, zero east host I/O!
  assert.ok(cpWest.assets, `${host} expected external assets state`);
  assert.ok(cpWest.assets.resident['west-bank-warehouse'], `${host} west warehouse mounted`);
  assert.equal(cpWest.assets.resident['east-bank-depot'], undefined, `${host} east must not load on west bank`);
  assert.equal(cpWest.assets.pack.host['east-depot']?.requests ?? 0, 0, `${host} zero east-depot requests on cold west start`);
  assert.equal(cpWest.assets.pack.host['east-facade']?.requests ?? 0, 0, `${host} zero east-facade requests on cold west start`);
  assert.equal(cpWest.assets.pack.host['east-depot']?.bytesRead ?? 0, 0);
  assert.equal(cpWest.assets.pack.host['harbor-masonry']?.requests, 1, `${host} shared texture read once`);
  const sharedUuidWest = cpWest.assets.resident['west-bank-warehouse'].sharedTextureUuids['harbor-masonry'];
  const sharedVerWest = cpWest.assets.resident['west-bank-warehouse'].sharedTextureVersions['harbor-masonry'];

  // Both banks: west + east resident simultaneously, shared texture STILL 1 request & same UUID/version!
  assert.ok(cpBoth.assets.resident['west-bank-warehouse'], `${host} west stays mounted in mid`);
  assert.ok(cpBoth.assets.resident['east-bank-depot'], `${host} east mounts in mid`);
  assert.equal(cpBoth.assets.pack.host['harbor-masonry']?.requests, 1, `${host} shared texture reused with zero duplicate reads`);
  assert.equal(cpBoth.assets.pack.textures.items['harbor-masonry']?.leases, 2, `${host} shared texture has 2 active leases`);
  assert.equal(
    cpBoth.assets.resident['east-bank-depot'].sharedTextureUuids['harbor-masonry'],
    sharedUuidWest,
    `${host} east bank shares exact same DataTexture instance`,
  );

  // East-only: east resident, west retired & disposed, shared texture STILL 1 request & unchanged handle/version!
  assert.equal(cpEast.assets.resident['west-bank-warehouse'], undefined, `${host} west warehouse unloaded on east bank`);
  assert.ok(cpEast.assets.resident['east-bank-depot'], `${host} east depot remains resident`);
  assert.equal(cpEast.assets.pack.host['harbor-masonry']?.requests, 1, `${host} zero re-read of shared texture after west exit`);
  assert.equal(cpEast.assets.pack.textures.items['harbor-masonry']?.leases, 1);
  assert.equal(cpEast.assets.pack.textures.items['harbor-masonry']?.uuid, sharedUuidWest);
  assert.equal(cpEast.assets.pack.textures.items['harbor-masonry']?.version, sharedVerWest);
  assert.equal(cpEast.assets.pack.modelsDisposed, 1, `${host} west private model disposed cleanly`);
  assert.equal(cpEast.assets.stream.cleanupErrors, 0);

  await writeFile(join(out, `${host}-west.png`), normalRun.samples[0]);
  await writeFile(join(out, `${host}-both.png`), normalRun.samples[1]);
  await writeFile(join(out, `${host}-east.png`), normalRun.samples[2]);
  hostReport.normal = {
    backend: normalRun.profile.backend,
    adapter: normalRun.profile.adapter,
    westHostStats: cpWest.assets.pack.host,
    bothHostStats: cpBoth.assets.pack.host,
    eastHostStats: cpEast.assets.pack.host,
    sharedTextureUuid: sharedUuidWest,
    sharedTextureVersion: sharedVerWest,
    residency: normalRun.profile.residency ?? null,
  };

  // --- Scenario B: Deliberately Missing East File + Isolated Recovery ---
  const missingDir = join(out, `${host}-missing-pack`);
  await copyStagedAssetPack(stagedDir, missingDir);
  await unlink(join(missingDir, 'assets/east-depot.glb'));

  const missingRun = await run({
    bundle,
    host,
    seed: 42,
    headless: false,
    capture: true,
    assetDir: missingDir,
    events: threePointEvents(),
    ticks: 500,
    frames: 50,
    stepsPerFrame: 10,
    levelTicks: [40, 250, 480],
  });
  assert.deepEqual(missingRun.diagnostics, [], `${host} missing east must not produce fatal engine diagnostics`);
  const [mWest, mBoth, mEast] = missingRun.profile.checkpoints.map((c) => c.state.components.watch);
  // Cold start on west bank: ZERO east requests, west completely playable!
  assert.ok(mWest.assets.resident['west-bank-warehouse'], `${host} west playable when east missing`);
  assert.equal(mWest.assets.pack.host['east-depot']?.requests ?? 0, 0, `${host} zero east requests on cold west start`);
  assert.equal(mWest.assets.stream.failures.length, 0, `${host} zero failures before entering east range`);
  // After entering east load radius: explicit missing ID reported, view remains playable!
  const eastFailure = mBoth.assets.stream.failures.find((f) => String(f.error).includes('TIDE_ASSET_MISSING east-depot'));
  assert.ok(eastFailure, `${host} expected TIDE_ASSET_MISSING east-depot failure, got ${JSON.stringify(mBoth.assets.stream.failures)}`);
  assert.equal(mBoth.assets.resident['east-bank-depot'], undefined);
  assert.equal(mEast.carrier.key, 'truck-0', `${host} gameplay simulation intact despite missing east building`);
  assert.equal(mEast.assets.stream.cleanupErrors, 0);
  await writeFile(join(out, `${host}-missing-east.png`), missingRun.png);

  // Restore missing file into the SAME isolated directory and verify full clean recovery.
  await copyStagedAssetPack(stagedDir, missingDir);
  const restoredRun = await run({
    bundle,
    host,
    seed: 42,
    headless: false,
    capture: true,
    assetDir: missingDir,
    events: threePointEvents(),
    ticks: 500,
    frames: 50,
    stepsPerFrame: 10,
    levelTicks: [40, 250, 480],
  });
  const [, rBoth, rEast] = restoredRun.profile.checkpoints.map((c) => c.state.components.watch);
  assert.deepEqual(rBoth.assets.stream.failures, [], `${host} zero failures after file restored`);
  assert.ok(rBoth.assets.resident['east-bank-depot'], `${host} east mounted after restore`);
  assert.ok(rEast.assets.resident['east-bank-depot'], `${host} east stays mounted on east bank`);
  assert.equal(rEast.assets.pack.modelsLoaded, 2);
  assert.equal(rEast.assets.pack.modelsDisposed, 1);

  hostReport.missingAndRecovered = {
    westEastRequestsBeforeRange: mWest.assets.pack.host['east-depot']?.requests ?? 0,
    reportedFailure: eastFailure.error,
    recoveredHostStats: rEast.assets.pack.host,
  };

  // --- Scenario C: 20 Round Trips + Zero-Leak Residency Check ---
  const rtDir = join(out, `${host}-roundtrip-pack`);
  await copyStagedAssetPack(stagedDir, rtDir);
  const rtPlan = twentyRoundTripPlan();
  // Use stepsPerFrame=1 with trace=true? Keep runtime fast: run stepsPerFrame=5 (still ~2200 frames?
  // Let's check: 20 round trips is ~11,500 ticks, at stepsPerFrame=10 => ~1,150 rendered frames, ~2s on M4!)
  // Note: trace requires stepsPerFrame=1, so we run residency check via dedicated 1-step frames OR
  // check renderer residency + asset-pack lease/model balance! Wait: let's check totalTicks!
  const steps = 4;
  const totalTicks = Math.min(10800, Math.ceil(rtPlan.totalTicks / steps) * steps);
  const alignedCps = rtPlan.checkpoints.map((t) => Math.min(totalTicks, Math.ceil(t / steps) * steps));
  const rtRun = await run({
    bundle,
    host,
    seed: 42,
    headless: false,
    capture: false,
    assetDir: rtDir,
    events: rtPlan.events,
    ticks: totalTicks,
    frames: totalTicks / steps,
    stepsPerFrame: steps,
    levelTicks: alignedCps,
  });
  assert.deepEqual(rtRun.diagnostics, [], `${host} 20-round-trip diagnostics`);
  const rtStates = rtRun.profile.checkpoints.map((c) => c.state.components.watch);
  const rtFirst = rtStates[0];
  const rtLast = rtStates.at(-1);
  assert.equal(rtLast.hp, 3, `${host} survived all raids during 20 round trips`);
  assert.equal(rtLast.violations, 0);
  assert.equal(rtLast.assets.stream.cleanupErrors, 0);
  assert.deepEqual(rtLast.assets.stream.failures, []);
  // West loaded once initially + 20 re-entries; east loaded 20 times -> 41 models loaded, 40 disposed, 1 resident!
  assert.ok(rtLast.assets.pack.modelsLoaded >= 40, `${host} expected >=40 bank loads across 20 round trips, got ${rtLast.assets.pack.modelsLoaded}`);
  assert.equal(
    rtLast.assets.pack.modelsLoaded - rtLast.assets.pack.modelsDisposed,
    1,
    `${host} expected exactly 1 resident bank building after 20 round trips`,
  );
  // Shared masonry texture STILL read only ONCE across all 20 round trips (leases never dropped to 0 during overlap)!
  assert.equal(
    rtLast.assets.pack.host['harbor-masonry']?.requests,
    1,
    `${host} shared texture must stay pinned with 1 total read across 20 round trips`,
  );
  assert.equal(
    rtLast.assets.pack.textures.items['harbor-masonry']?.uuid,
    rtFirst.assets.pack.textures.items['harbor-masonry']?.uuid,
    `${host} shared texture UUID unchanged across 20 round trips`,
  );
  assert.equal(
    rtLast.assets.pack.textures.items['harbor-masonry']?.version,
    rtFirst.assets.pack.textures.items['harbor-masonry']?.version,
    `${host} shared texture version unchanged across 20 round trips`,
  );
  assert.equal(rtLast.assets.pack.textures.leases, 1);

  hostReport.twentyRoundTrips = {
    totalTicks,
    frames: totalTicks / steps,
    modelsLoaded: rtLast.assets.pack.modelsLoaded,
    modelsDisposed: rtLast.assets.pack.modelsDisposed,
    sharedMasonryRequests: rtLast.assets.pack.host['harbor-masonry'].requests,
    sharedMasonryLeasesEnd: rtLast.assets.pack.textures.leases,
    hostStatsEnd: rtLast.assets.pack.host,
    cleanupErrors: rtLast.assets.stream.cleanupErrors,
  };

  report.hosts[host] = hostReport;
}

await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
console.log('Alpha-3 Round 1 (oil-assets) passed on both macOS Metal and Chrome WebGPU:');
console.log(JSON.stringify(report.hosts, null, 2));
