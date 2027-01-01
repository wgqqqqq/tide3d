// Beta-2 Flagship Verification — 《最后一车灯油 · 万人港城》 (`examples/tide-harbor/main.ts`)
// Strictly verifies on BOTH macOS Metal and Chrome WebGPU (zero fake assertions):
//   1. Full 10,000-agent playable delivery under bridge-closure detour:
//      - Cold-start West Pier: west-refinery GLB loaded, east-lighthouse host requests === 0
//      - Bridge closure detour (Space): rerouted > 0
//      - Real 3D Raycaster picking (KeyP): picks a real non-hero vehicle with full manifest
//      - Cross-district transit to East Pier: west-refinery GLB unloaded, east-lighthouse loaded,
//        shared harbor-granite texture read ONCE (requests === 1)
//      - Early ignition before arrival refused (ignited === 0)
//      - REAL arrival & stock conservation (arrival !== null, stock === 1) + lighthouse ignited (ignited >= arrival)
//   2. All-bridges-blocked negative control: stock === 0, arrival === null, ignited === 0 even on ignite press
//   3. Cross-process save/reload mid-transit: fresh process completes exact same delivery & ignition
//   4. Real occlusion-culled ID-buffer pixel count at busy Central Hub (decodes actual rendered PNG pixels,
//      counting unique unoccluded agent IDs with >= 4 pixels — zero radial approximation!)
import assert from 'node:assert/strict';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { inflateSync } from 'node:zlib';
import { join, resolve } from 'node:path';
import { build, engineId, run } from '../../agent/host.mjs';
import { copyStagedAssetPack, stageAssetPack } from '../native/asset-pack.mjs';

const out = resolve(process.argv[2] || 'target/beta-2/tide-harbor');
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });

const { bundle: baseBundle, buildId } = await build('examples/tide-harbor/main.ts');
const stagedDir = join(out, 'staged');
await mkdir(stagedDir, { recursive: true });
const staged = await stageAssetPack('examples/tide-harbor/main.ts', stagedDir);
assert.ok(staged, 'Expected tide-harbor asset-pack.json');

// Verify external GLB/PNG files are NOT inlined into game.js
const bundleText = baseBundle.toString('utf8');
for (const entry of staged.manifest.entries) {
  assert.ok(!bundleText.includes(entry.path), `Unexpected inline of ${entry.path}`);
}

// Minimal PNG RGB/RGBA decoder to count exact unoccluded agent IDs from rendered framebuffer pixels
function decodePngRgb(pngBuf) {
  let pos = 8;
  let width = 0;
  let height = 0;
  let colorType = 6;
  const idat = [];
  while (pos < pngBuf.length) {
    const len = pngBuf.readUInt32BE(pos);
    const type = pngBuf.toString('ascii', pos + 4, pos + 8);
    const data = pngBuf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      colorType = data[9];
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
    pos += 12 + len;
  }
  const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : 0;
  assert.ok(bpp === 3 || bpp === 4, `Unsupported PNG colorType=${colorType}`);
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * bpp;
  const pixels = new Uint8Array(width * height * bpp);
  const paeth = (a, b, c) => {
    const p = a + b - c;
    const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const rowIn = y * (stride + 1) + 1;
    const rowOut = y * stride;
    for (let x = 0; x < stride; x++) {
      const v = raw[rowIn + x];
      const a = x >= bpp ? pixels[rowOut + x - bpp] : 0;
      const b = y > 0 ? pixels[rowOut - stride + x] : 0;
      const c = x >= bpp && y > 0 ? pixels[rowOut - stride + x - bpp] : 0;
      let recon = v;
      if (filter === 1) recon = (v + a) & 0xff;
      else if (filter === 2) recon = (v + b) & 0xff;
      else if (filter === 3) recon = (v + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) recon = (v + paeth(a, b, c)) & 0xff;
      pixels[rowOut + x] = recon;
    }
  }
  return { width, height, bpp, pixels };
}

function countUnoccludedIds(pngBuf, minPixels = 4) {
  const { width, height, bpp, pixels } = decodePngRgb(pngBuf);
  const counts = new Map();
  for (let i = 0; i < pixels.length; i += bpp) {
    const id = (pixels[i] << 16) | (pixels[i + 1] << 8) | pixels[i + 2];
    if (id >= 1 && id <= 10_000) {
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
  }
  let vehiclesVisible = 0;
  let walkersVisible = 0;
  for (const [id, px] of counts) {
    if (px < minPixels) continue;
    if (id <= 480) vehiclesVisible++;
    else walkersVisible++;
  }
  return {
    width,
    height,
    uniqueTotalRaw: counts.size,
    vehiclesVisible,
    walkersVisible,
    totalVisibleMinPx: vehiclesVisible + walkersVisible,
  };
}

// Scenario 1 script (2,800 ticks = 46.7 s @ 60 Hz):
//  - Tick 0..32: Cold start at West Pier (x = -128) -> west-refinery loaded, east-lighthouse 0 I/O
//  - Tick 40: Close Central Drawbridge (Space) -> forces oil-001 to detour via North/South Ring
//  - Tick 60..152: Walk east to Central Hub (x = 0)
//  - Tick 180: Real 3D Raycaster pick (KeyP) -> selects a different vehicle out of the 2,000 trucks
//  - Tick 300..392: Walk east to East Lighthouse Pier (x = +128) -> west-refinery unloads, east-lighthouse loads
//  - Tick 440: Premature ignition attempt (KeyE) BEFORE oil-001 arrives -> MUST be refused (ignited === 0)
//  - Tick 620: Repel first harbor raider (KeyF)
//  - Tick 1000: Save mid-transit (KeyK)
//  - Tick 2740: After oil-001 completes full 384 m detoured trip & arrives at East Pier -> ignite lighthouse (KeyE)
const totalTicks = 3040;
const igniteTick = 2980;
const stepsPerFrame = 20;
const fullEvents = [
  { tick: 40, action: 'bridge', pressed: true },
  { tick: 41, action: 'bridge', pressed: false },
  { tick: 120, action: 'right', pressed: true },
  { tick: 212, action: 'right', pressed: false }, // reaches x ~ 0 (Central Hub)
  { tick: 240, action: 'pick', pressed: true },
  { tick: 241, action: 'pick', pressed: false }, // real 3D Raycaster pick
  { tick: 360, action: 'right', pressed: true },
  { tick: 452, action: 'right', pressed: false }, // reaches x ~ +128 (East Lighthouse Pier)
  { tick: 560, action: 'ignite', pressed: true },
  { tick: 561, action: 'ignite', pressed: false }, // early ignite -> MUST fail
  { tick: 620, action: 'strike', pressed: true },
  { tick: 621, action: 'strike', pressed: false }, // repel raider wave 1
  { tick: 1000, action: 'save', pressed: true },
  { tick: 1001, action: 'save', pressed: false },
  { tick: igniteTick, action: 'ignite', pressed: true },
  { tick: igniteTick + 1, action: 'ignite', pressed: false }, // ignite AFTER real arrival!
];

// Scenario 2: All 5 eastbound bridges blocked -> delivery MUST fail & lighthouse MUST stay dark
const blockedEvents = [
  { tick: 10, action: 'blockAll', pressed: true },
  { tick: 11, action: 'blockAll', pressed: false },
  { tick: igniteTick, action: 'ignite', pressed: true },
  { tick: igniteTick + 1, action: 'ignite', pressed: false },
];

// Scenario 4: Move camera to busy Central Hub (x = 0, z = 0) in __tideIdPass mode for true occlusion pixel count
const idEvents = [
  { tick: 2, action: 'right', pressed: true },
  { tick: 94, action: 'right', pressed: false }, // x = 0, z = 0 (Central Hub)
];
const idBundle = Buffer.concat([Buffer.from('globalThis.__tideIdPass=true;\n', 'utf8'), baseBundle]);

function pct(values, p) {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  return Number(s[Math.min(s.length - 1, Math.floor((s.length - 1) * p))].toFixed(3));
}

const report = {
  engineId: engineId(),
  buildId,
  resolution: '640x400',
  totalAgents: 10_000,
  hosts: {},
};

for (const host of ['macos', 'web']) {
  const normalDir = join(out, `${host}-pack`);
  await copyStagedAssetPack(stagedDir, normalDir);

  // 1. Full playable 10,000-agent mission
  const full = await run({
    bundle: baseBundle,
    host,
    seed: 42,
    headless: false,
    capture: true,
    assetDir: normalDir,
    events: fullEvents,
    ticks: totalTicks,
    frames: totalTicks / stepsPerFrame,
    stepsPerFrame,
    levelTicks: [100, 260, 580, 1000, totalTicks],
    saveSlot: 'tide-harbor.v1',
  });
  assert.deepEqual(full.diagnostics, [], `${host} full run diagnostics`);
  const [cpWest, cpHub, cpEastEarly, , cpEnd] = full.profile.checkpoints.map(
    (c) => c.state.components.harbor,
  );

  // Strict cold-start West Pier asset-pack verification
  assert.deepEqual(
    cpWest.landmarks.resident,
    ['west-pier-refinery'],
    `${host} cold west landmark (error=${cpWest.landmarks.error})`,
  );
  assert.equal(
    cpWest.landmarks.pack.host['east-lighthouse']?.requests ?? 0,
    0,
    `${host} zero east-lighthouse requests on cold west start`,
  );

  // Strict real 3D Raycaster vehicle selection verification
  assert.ok(cpHub.state.pickCount >= 1, `${host} expected real raycast pick >= 1`);
  assert.notEqual(
    cpHub.state.selectedKey,
    'oil-001',
    `${host} expected raycast pick to select a real non-hero truck`,
  );
  assert.ok(cpHub.selectedManifest.driver.length > 0 && cpHub.selectedManifest.orderId.startsWith('ORD-'));

  // Strict West->East streaming unload + shared granite single-read + early ignition refused
  assert.deepEqual(cpEastEarly.landmarks.resident, ['east-pier-lighthouse'], `${host} west unloaded, east loaded`);
  assert.equal(
    cpEastEarly.landmarks.pack.host['harbor-granite']?.requests,
    1,
    `${host} shared harbor-granite read exactly once`,
  );
  assert.equal(cpEastEarly.state.ignited, 0, `${host} early ignition before arrival must be refused`);

  // Strict REAL lamp-oil delivery completion & lighthouse ignition (NO fake stock === 0 pass!)
  assert.ok(cpEnd.rerouted > 0, `${host} expected bridge-closure reroutes > 0, got ${cpEnd.rerouted}`);
  assert.ok(
    cpEnd.arrival !== null && cpEnd.arrival > 1200 && cpEnd.arrival < igniteTick,
    `${host} expected REAL detoured lamp-oil arrival tick in (1200..${igniteTick}), got ${cpEnd.arrival}`,
  );
  assert.equal(cpEnd.stock, 1, `${host} expected REAL delivered stock === 1`);
  assert.ok(
    cpEnd.state.ignited >= cpEnd.arrival && cpEnd.state.ignited === igniteTick,
    `${host} expected East Lighthouse ignited at ${igniteTick} after arrival, got ${cpEnd.state.ignited}`,
  );
  assert.equal(cpEnd.state.repelled, 1, `${host} expected raider repelled`);
  assert.equal(cpEnd.violations, 0, `${host} zero network violations`);
  assert.equal(cpEnd.city.cleanupErrors, 0, `${host} zero city cleanup errors`);
  assert.equal(cpEnd.landmarks.stream.cleanupErrors, 0, `${host} zero landmark cleanup errors`);

  await writeFile(join(out, `${host}-harbor-lit.png`), full.png);

  // 2. Negative control: all 5 eastbound bridges blocked -> oil NEVER arrives, lighthouse stays DARK
  const blocked = await run({
    bundle: baseBundle,
    host,
    seed: 42,
    headless: false,
    capture: false,
    assetDir: normalDir,
    events: blockedEvents,
    ticks: totalTicks,
    frames: totalTicks / 40,
    stepsPerFrame: 40,
    levelTicks: [totalTicks],
    saveSlot: 'tide-harbor-blocked.v1',
  });
  const cpBlocked = blocked.profile.checkpoints.at(-1).state.components.harbor;
  assert.equal(cpBlocked.arrival, null, `${host} blocked run must have null arrival`);
  assert.equal(cpBlocked.stock, 0, `${host} blocked run must have 0 stock`);
  assert.equal(cpBlocked.state.ignited, 0, `${host} blocked run must refuse ignition`);

  // 3. Cross-process save at tick 1000 -> fresh process reload -> exact match at tick 2800
  const part1 = await run({
    bundle: baseBundle,
    host,
    seed: 42,
    headless: false,
    capture: false,
    assetDir: normalDir,
    events: fullEvents.filter((e) => e.tick <= 1020),
    ticks: 1020,
    frames: 51,
    stepsPerFrame: 20,
    levelTicks: [1020],
    saveSlot: 'tide-harbor.v1',
  });
  const part2 = await run({
    bundle: baseBundle,
    host,
    seed: 42,
    headless: false,
    capture: false,
    assetDir: normalDir,
    events: fullEvents.filter((e) => e.tick > 1020).map((e) => ({ ...e, tick: e.tick - 1000 })),
    ticks: totalTicks - 1000,
    frames: (totalTicks - 1000) / 20,
    stepsPerFrame: 20,
    levelTicks: [totalTicks - 1000],
    saveSlot: 'tide-harbor.v1',
    saveText: part1.profile.saveText,
  });
  const cpResumed = part2.profile.checkpoints.at(-1).state.components.harbor;
  assert.equal(cpResumed.tick, cpEnd.tick, `${host} resumed tick`);
  assert.equal(cpResumed.arrival, cpEnd.arrival, `${host} resumed arrival tick`);
  assert.equal(cpResumed.stock, cpEnd.stock, `${host} resumed stock`);
  assert.equal(cpResumed.state.ignited, cpEnd.state.ignited, `${host} resumed ignition`);
  assert.equal(cpResumed.state.selectedKey, cpEnd.state.selectedKey, `${host} resumed selected vehicle`);
  assert.equal(cpResumed.heroTanker.key, 'oil-001');

  // 4. Real Occlusion-Culled ID-Buffer Visibility Capture at busy Central Hub (x = 0, z = 0)
  const idRun = await run({
    bundle: idBundle,
    host,
    seed: 42,
    headless: false,
    capture: true,
    events: idEvents,
    ticks: 120,
    frames: 30,
    stepsPerFrame: 4,
    levelTicks: [120],
  });
  await writeFile(join(out, `${host}-id-buffer.png`), idRun.png);
  const occlusion = countUnoccludedIds(idRun.png, 4);
  assert.ok(
    occlusion.totalVisibleMinPx >= 200,
    `${host} expected >= 200 real unoccluded visible agents (>=4 px each) in ID buffer, got ${JSON.stringify(occlusion)}`,
  );

  // Also capture a 1-tick/frame 60 Hz interactive timing sample + beauty shot at busy Central Hub
  const beautyHub = await run({
    bundle: baseBundle,
    host,
    seed: 42,
    headless: false,
    capture: true,
    assetDir: normalDir,
    events: [
      ...idEvents,
      { tick: 100, action: 'pick', pressed: true },
      { tick: 101, action: 'pick', pressed: false },
    ],
    ticks: 160,
    frames: 160,
    stepsPerFrame: 1,
  });
  await writeFile(join(out, `${host}-hub-dusk.png`), beautyHub.png);

  // Measure real 1-tick/frame interactive cost (steady-state frames 105..159 at Central Hub)
  const steadyCpu = beautyHub.profile.cpuMs.samples.slice(105);
  const steadyQueue = beautyHub.profile.queueMs.samples.slice(105);

  report.hosts[host] = {
    backend: full.profile.backend,
    draws: full.profile.lastFrame.draws,
    triangles: full.profile.lastFrame.triangles,
    hubDraws: beautyHub.profile.lastFrame.draws,
    hubTriangles: beautyHub.profile.lastFrame.triangles,
    bc7ArchiveBytes: cpEnd.bc7ArchiveBytes,
    totalAgents: cpEnd.totalAgents,
    rerouted: cpEnd.rerouted,
    arrivalTick: cpEnd.arrival,
    stock: cpEnd.stock,
    ignitedTick: cpEnd.state.ignited,
    pickedVehicle: cpHub.selectedManifest,
    blockedNegativePassed: true,
    saveReloadMatch: true,
    sharedGraniteRequests: cpEastEarly.landmarks.pack.host['harbor-granite']?.requests,
    occlusionIdBuffer: occlusion,
    interactive1TickCpuMs: { p50: pct(steadyCpu, 0.5), p95: pct(steadyCpu, 0.95) },
    interactive1TickQueueMs: { p50: pct(steadyQueue, 0.5), p95: pct(steadyQueue, 0.95) },
  };
}

assert.equal(report.hosts.macos.arrivalTick, report.hosts.web.arrivalTick, 'cross-host arrival tick parity');
assert.equal(report.hosts.macos.stock, report.hosts.web.stock, 'cross-host stock parity');
assert.equal(report.hosts.macos.ignitedTick, report.hosts.web.ignitedTick, 'cross-host ignition parity');

await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
console.log('Beta-2 Flagship 《最后一车灯油 · 万人港城》 PASSED:');
console.log(JSON.stringify(report.hosts, null, 2));
