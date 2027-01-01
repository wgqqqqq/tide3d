// The same entry drives QuickJS and Chrome. --logic runs the two simulations
// without rendering. Only the full gate accepts asset residency and ID pixels.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { inflateSync } from 'node:zlib';
import { join, resolve } from 'node:path';
import { build, engineId, run } from '../../agent/host.mjs';
import { stageAssetPack } from '../native/asset-pack.mjs';

const args = process.argv.slice(2);
const logic = args.includes('--logic');
const out = resolve(
  args.find((a) => !a.startsWith('--')) ||
    (logic ? 'target/beta-2/logic' : 'target/beta-2/tide-harbor'),
);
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
    const pa = Math.abs(p - a),
      pb = Math.abs(p - b),
      pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    assert.ok(filter <= 4);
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
    assert.ok(id <= 10_000, `Unexpected ID-pass color ${id}`);
    if (id >= 1) {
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

const tap = (action, tick, until = tick + 1) => [
  { tick, action, pressed: true },
  { tick: until, action, pressed: false },
];
const saveSlot = 'tide-harbor.v2';
const east = 'east-lighthouse';
const bridges = [1, 5, 9, 13, 17];
const nodes = {
  'west-refinery': 10,
  'north-docks': 2,
  'central-quay': 12,
  'iron-foundry': 20,
  'customs-yard': 22,
  [east]: 14,
};
const idBundle = Buffer.concat([Buffer.from('globalThis.__tideIdPass=true;\n'), baseBundle]);
const report = { engineId: engineId(), buildId, mode: logic ? 'logic' : 'rendered', hosts: {} };

function checkManifest(cp, saved) {
  const { plan, records, stock } = JSON.parse(saved.systems.cargo);
  const { sites, orders } = JSON.parse(plan);
  assert.equal(cp.totalAgents, 10000);
  assert.equal(cp.fleet.length, 480);
  assert.equal(orders.length, 480);
  assert.equal(records.length, orders.length);
  assert.equal(new Set(cp.fleet.map((p) => p.manifest.key)).size, 480);
  assert.equal(new Set(cp.fleet.map((p) => p.manifest.orderId)).size, 480);
  assert.equal(sites.length, 6);
  for (const [index, site] of sites.entries()) {
    const node = nodes[site.id];
    assert.deepEqual([site.x, site.z], [((node % 5) - 2) * 64, (Math.floor(node / 5) - 2) * 64]);
    assert.equal(site.stock, orders.filter((o) => o.from === site.id).length);
    assert.equal(cp.stocks[site.id], 0);
    const arrivals = records.filter((r, i) => r.arrived && orders[i].to === site.id);
    assert.equal(stock[index], arrivals.length);
  }
  const ledger = new Map(orders.map((o) => [o.id, o]));
  for (const { manifest: m, goal, arrivedTick } of cp.fleet) {
    assert.equal(arrivedTick, null);
    assert.equal(m.destinationNode, goal);
    assert.equal(m.destinationNode, nodes[m.destinationId]);
    assert.equal(m.originNode, nodes[m.originId]);
    assert.notEqual(m.originNode, m.destinationNode);
    assert.deepEqual(ledger.get(m.orderId), {
      id: m.orderId,
      carrier: m.key,
      from: m.originId,
      to: m.destinationId,
      quantity: 1,
    });
  }
  assert.deepEqual(
    orders.filter((o) => o.to === east).map((o) => o.carrier),
    ['oil-001'],
  );
  assert.equal(cp.manifest.originId, 'west-refinery');
  for (const [i, r] of records.entries()) {
    assert.equal(r.order, orders[i].id);
    assert.ok(r.sample && r.sample[0] > 0);
    if (!r.arrived) assert.equal(r.sample[0], 1000, 'every pending carrier observed at save tick');
  }
}

function stats(samples) {
  const a = samples.toSorted((x, y) => x - y);
  assert.ok(a.length && a.every(Number.isFinite));
  const median = (a[(a.length - 1) >> 1] + a[a.length >> 1]) / 2;
  return { min: a[0], median, p95: a[Math.ceil(a.length * 0.95) - 1], max: a.at(-1) };
}

function checkpoint(saveText) {
  assert.ok(saveText?.length, 'missing game save');
  return JSON.parse(saveText).levels.harbor.tideHarbor;
}

function compareResumed(reference, resumed) {
  for (const key of [
    'tick',
    'state',
    'selectedPose',
    'manifest',
    'liveRoute',
    'orderStatus',
    'arrival',
    'stocks',
    'heroTanker',
    'closed',
    'visibleGates',
    'rerouted',
  ])
    assert.deepEqual(resumed[key], reference[key], 'restored ' + key);
}

for (const host of ['macos', 'web']) {
  async function play(name, events, ticks, points, opts = {}) {
    const { bundle = baseBundle, stride = 10, saveText, shots = [], render = !logic } = opts;
    const frames = render ? ticks / stride : 0;
    assert.ok(Number.isInteger(frames));
    const result = await run({
      bundle,
      host,
      seed: 42,
      events: events.toSorted((a, b) => a.tick - b.tick),
      headless: !render,
      ticks,
      frames,
      stepsPerFrame: stride,
      levelTicks: points,
      saveSlot,
      saveText,
      assetDir: render ? stagedDir : undefined,
      sampleFrames: render && shots.length ? shots.map((t) => t / stride) : undefined,
      capture: render && bundle === baseBundle,
    });
    const { profile, diagnostics, png, samples } = result;
    assert.deepEqual(diagnostics, [], host + ' ' + name);
    assert.equal(profile.frames, frames);
    if (render) {
      assert.equal(profile.backend, host === 'macos' ? 'Metal' : 'WebGPU');
      if (png) await writeFile(join(out, host + '-' + name + '.png'), png);
      if (shots.length) {
        assert.equal(samples.length, shots.length);
        for (const [i, t] of shots.entries())
          await writeFile(join(out, host + '-' + name + '-' + t + '.png'), samples[i]);
      }
    } else {
      assert.equal(profile.backend, null);
    }
    assert.equal(profile.checkpoints.length, points.length);
    const checkpoints = profile.checkpoints.map((p) => p.state.components.harbor);
    for (const c of checkpoints) {
      assert.equal(c.violations, 0);
      assert.equal(c.city.totalBuildings, 380);
      assert.equal(c.city.cleanupErrors, 0);
      assert.deepEqual(c.city.failures, []);
      assert.deepEqual(c.visibleGates, c.closed);
      assert.equal(c.selectedPose.key, c.manifest.key);
      assert.equal(c.stocks[c.manifest.destinationId], c.orderStatus.destinationStock);
      if (render) {
        assert.equal(c.landmarks.error, null);
        assert.deepEqual(c.landmarks.stream.failures, []);
        assert.equal(c.landmarks.stream.cleanupErrors, 0);
      }
    }
    return { checkpoints, samples, profile };
  }

  // Select via the real ray, close a future lane, leave its block, walk back to
  // the moving vehicle, then follow it through the receipt and the return trip.
  const freight = await play(
    'freight',
    [
      ...tap('right', 120, 212),
      ...tap('pick', 240),
      ...tap('divert', 241),
      ...tap('right', 360, 452),
      ...tap('left', 540, 675),
      ...tap('up', 676, 723),
      ...tap('track', 760),
      ...tap('save', 1000),
    ],
    2100,
    [1, 100, 240, 241, 500, 740, 780, 1000, 2100],
    {
      shots: [100, 240, 260, 500, 740, 1000, 1500],
    },
  );
  const [init, west, picked, diverted, away, near, tracked, halfway, delivered] =
    freight.checkpoints;
  const save = checkpoint(freight.profile.saveText);
  checkManifest(init, save);
  assert.equal(save.state.selectedKey, picked.manifest.key);
  assert.equal(save.state.diversionEdge, picked.liveRoute.nextClosure);
  assert.equal(save.state.tracking, true);
  assert.equal(picked.state.pickCount, 1);
  assert.notEqual(picked.manifest.key, 'oil-001');
  assert.equal(picked.manifest.isOilTanker, false);
  assert.ok(picked.manifest.driver && picked.manifest.cargo);
  assert.equal(picked.selectedPose.goal, picked.manifest.destinationNode);
  assert.equal(picked.liveRoute.routeNodes.at(-1), picked.manifest.destinationNode);
  assert.equal(picked.orderStatus.arrivedTick, null);
  assert.deepEqual(diverted.closed, [picked.liveRoute.nextClosure]);
  assert.ok(picked.liveRoute.etaSec > 0 && diverted.liveRoute.etaSec > picked.liveRoute.etaSec);
  assert.ok(diverted.liveRoute.remainingMeters > picked.liveRoute.remainingMeters);
  assert.notDeepEqual(diverted.liveRoute.routeNodes, picked.liveRoute.routeNodes);
  assert.ok(diverted.rerouted > picked.rerouted);
  assert.ok(picked.city.nearKeys.includes(picked.selectedCell));
  assert.ok(!away.city.nearKeys.includes(picked.selectedCell));
  assert.ok(Math.abs(away.focus[0] - away.selectedPose.x) > 100);
  assert.ok(near.city.nearKeys.includes(near.selectedCell));
  assert.ok(
    Math.hypot(near.state.x / 10 - near.selectedPose.x, near.state.z / 10 - near.selectedPose.z) <
      10,
  );
  assert.notEqual(near.selectedCell, picked.selectedCell);
  assert.deepEqual(
    [near.selectedPose.from, near.selectedPose.to],
    diverted.liveRoute.routeNodes.slice(0, 2),
  );
  assert.deepEqual(tracked.focus, [tracked.selectedPose.x, tracked.selectedPose.z]);
  for (const c of [diverted, away, near, tracked, halfway, delivered]) {
    assert.deepEqual(c.manifest, picked.manifest);
    assert.equal(c.state.selectedKey, picked.manifest.key);
  }
  if (!logic) {
    assert.deepEqual(west.landmarks.resident, ['west-pier-refinery']);
    assert.equal(west.landmarks.pack.host[east]?.requests ?? 0, 0);
    assert.deepEqual(away.landmarks.resident, ['east-pier-lighthouse']);
    assert.ok(away.landmarks.pack.modelsDisposed >= 1);
    assert.equal(away.landmarks.pack.host['harbor-granite'].requests, 1);
  }
  assert.equal(halfway.orderStatus.arrivedTick, null);
  const arrival = delivered.orderStatus.arrivedTick;
  assert.ok(arrival > halfway.tick && arrival < delivered.tick);
  assert.ok(delivered.orderStatus.destinationStock > picked.orderStatus.destinationStock);
  const reload = await play(
    'freight-resumed',
    [],
    1100,
    [arrival - 1001, arrival - 1000, arrival - 999, 1100],
    { saveText: freight.profile.saveText },
  );
  const [before, signed, after, returned] = reload.checkpoints;
  assert.equal(before.tick, arrival - 1);
  assert.equal(before.orderStatus.arrivedTick, null);
  assert.equal(signed.tick, arrival);
  assert.equal(signed.orderStatus.arrivedTick, arrival);
  assert.equal(signed.orderStatus.destinationStock, before.orderStatus.destinationStock + 1);
  assert.equal(after.orderStatus.arrivedTick, arrival);
  const destination = JSON.parse(JSON.parse(save.systems.cargo).plan).sites.find(
    (s) => s.id === picked.manifest.destinationId,
  );
  const distance = ({ selectedPose: p }) => Math.hypot(p.x - destination.x, p.z - destination.z);
  assert.ok(distance(before) > destination.radius && distance(signed) <= destination.radius);
  assert.ok(returned.selectedPose.trips >= 1);
  compareResumed(delivered, returned);

  const mission = [
    ...tap('bridge', 40),
    ...tap('right', 120, 304),
    ...tap('ignite', 560),
    ...tap('strike', 620),
    ...tap('save', 1000),
    ...tap('ignite', 2740),
  ];
  const full = await play('harbor-lit', mission, 2800, [39, 40, 560, 1000, 2800], { stride: 20 });
  const [open, closed, early, middle, end] = full.checkpoints;
  assert.deepEqual(open.closed, []);
  assert.deepEqual(closed.closed, [9]);
  assert.ok(closed.rerouted > open.rerouted);
  assert.ok(closed.liveRoute.etaSec > open.liveRoute.etaSec);
  assert.deepEqual([early.arrival, early.stock, early.state.ignited], [null, 0, 0]);
  assert.ok(Math.abs(early.state.x / 10 - 128) < 22);
  assert.equal(middle.arrival, null);
  assert.equal(end.stock, 1);
  assert.ok(end.arrival > 1200 && end.arrival < end.state.ignited);
  assert.equal(end.state.ignited, 2740);
  assert.equal(end.state.repelled, 1);
  const resumed = await play(
    'harbor-resumed',
    mission.filter((e) => e.tick > 1000).map((e) => ({ ...e, tick: e.tick - 1000 })),
    1800,
    [1800],
    { saveText: full.profile.saveText, stride: 20 },
  );
  compareResumed(end, resumed.checkpoints[0]);

  const blocked = await play(
    'blockade',
    [...tap('blockAll', 10), ...tap('right', 120, 304), ...tap('ignite', 2740)],
    2800,
    [10, 2800],
    { stride: 20 },
  );
  for (const c of blocked.checkpoints) {
    assert.equal(c.state.bridgeClosed, false);
    assert.deepEqual(c.visibleGates, bridges);
    assert.equal(c.liveRoute.blocked, true);
    assert.equal(c.liveRoute.etaSec, null);
    assert.deepEqual([c.arrival, c.stock, c.state.ignited], [null, 0, 0]);
  }
  const reopen = await play(
    'reopen',
    [...tap('divert', 10), ...tap('blockAll', 20), ...tap('blockAll', 120), ...tap('divert', 140)],
    2000,
    [10, 20, 120, 140, 2000],
    { stride: 20 },
  );
  assert.deepEqual(
    reopen.checkpoints.map((c) => c.visibleGates),
    [[9], bridges, [9], [], []],
  );
  const direct = reopen.checkpoints.at(-1);
  assert.ok(direct.arrival > 140 && direct.arrival < end.arrival);
  assert.equal(direct.stock, 1);

  const results = (report.hosts[host] = {
    backend: full.profile.backend,
    totalAgents: init.totalAgents,
    buildings: init.city.totalBuildings,
    orders: init.fleet.length,
    rerouted: end.rerouted,
    arrivalTick: end.arrival,
    stock: end.stock,
    ignitedTick: end.state.ignited,
    directArrival: direct.arrival,
    blockedGates: blocked.checkpoints[0].visibleGates,
    pickedVehicle: picked.manifest,
    freight: {
      original: picked.liveRoute,
      diversion: diverted.liveRoute,
      arrival,
      stockBefore: before.orderStatus.destinationStock,
      stockAfter: signed.orderStatus.destinationStock,
      finalStock: delivered.orderStatus.destinationStock,
      restoredStock: returned.orderStatus.destinationStock,
    },
  });
  if (logic) continue;
  // The keeper reaches the hub before tick 120. Sample the same uninterrupted
  // 600-step interval at 1 Hz. No replay from zero between samples.
  const hub = tap('right', 2, 94);
  const shots = Array.from({ length: 10 }, (_, i) => 120 + (i + 1) * 60);
  const ids = await play('id', [...hub, ...tap('bridge', 110)], 720, shots, {
    stride: 6,
    bundle: idBundle,
    shots,
  });
  const frames = ids.samples.map((png, i) => {
    const c = ids.checkpoints[i];
    assert.equal(c.tick, shots[i]);
    assert.ok(Math.hypot(...c.focus) < 2);
    assert.equal(c.city.residentBuildings, c.city.totalBuildings);
    assert.deepEqual(c.landmarks.resident, ['east-pier-lighthouse', 'west-pier-refinery']);
    assert.deepEqual(c.visibleGates, [9]);
    const pixels = countUnoccludedIds(png, 4);
    assert.deepEqual([pixels.width, pixels.height], [640, 400]);
    assert.ok(pixels.vehiclesVisible > 0 && pixels.walkersVisible > 0);
    assert.ok(
      pixels.totalVisibleMinPx >= 200,
      host + ' ID tick ' + c.tick + ': ' + JSON.stringify(pixels),
    );
    return { tick: c.tick, ...pixels };
  });
  const beauty = await play('hub-dusk', [...hub, ...tap('pick', 100)], 160, [], { stride: 1 });
  const { profile } = beauty;
  assert.equal(profile.cpuMs.samples.length, 160);
  Object.assign(results, {
    resolution: [640, 400],
    bc7ArchiveBytes: west.bc7ArchiveBytes,
    sharedGraniteRequests: away.landmarks.pack.host['harbor-granite'].requests,
    visibility: { frames, ...stats(frames.map((r) => r.totalVisibleMinPx)) },
    timing: {
      frames: [106, 160],
      stepsPerFrame: 1,
      draws: profile.lastFrame.draws,
      triangles: profile.lastFrame.triangles,
      cpuMs: stats(profile.cpuMs.samples.slice(105)),
      queueMs: stats(profile.queueMs.samples.slice(105)),
    },
  });
}

const { macos, web } = report.hosts;
for (const key of [
  'arrivalTick',
  'directArrival',
  'ignitedTick',
  'rerouted',
  'stock',
  'pickedVehicle',
])
  assert.deepEqual(macos[key], web[key], key);
for (const key of ['arrival', 'stockBefore', 'stockAfter', 'finalStock', 'restoredStock'])
  assert.equal(macos.freight[key], web.freight[key], key);
await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
console.log('Tide Harbor passed', report.mode, report.buildId);
for (const [host, r] of Object.entries(report.hosts)) {
  console.log(
    host,
    r.pickedVehicle.key,
    r.freight,
    'oil',
    r.arrivalTick,
    'visible min',
    r.visibility?.min,
  );
}
