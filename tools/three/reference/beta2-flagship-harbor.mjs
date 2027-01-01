// The same entry drives QuickJS and Chrome. --logic runs the two simulations
// without rendering. Only the full gate accepts asset residency and ID pixels.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { decodePngRgb } from './harbor/pixels.mjs';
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

function idPixels(pngBuf) {
  const { width, height, bpp, pixels } = decodePngRgb(pngBuf);
  const counts = new Map();
  for (let i = 0; i < pixels.length; i += bpp) {
    const id = (pixels[i] << 16) | (pixels[i + 1] << 8) | pixels[i + 2];
    assert.ok(id <= 10_000, `Unexpected ID-pass color ${id}`);
    if (id >= 1) {
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
  }
  return { width, height, counts };
}

function countUnoccludedIds(pngBuf, minPixels = 4) {
  const { width, height, counts } = idPixels(pngBuf);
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
const saveSlot = 'tide-harbor.v4';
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
    'result',
    'raid',
    'pedestrians',
    'strikeCooldown',
    'distanceToLight',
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

// Check the edge against the game's row-major 5x5 grid independently of
// the preview. A route can change without getting longer.
function routeEdges(nodes) {
  return nodes.slice(1).map((b, i) => {
    const a = nodes[i];
    const start = Math.min(a, b);
    if (Math.abs(b - a) === 5) return 20 + start;
    assert.equal(Math.abs(b - a), 1);
    assert.equal(Math.floor(a / 5), Math.floor(b / 5));
    return Math.floor(start / 5) * 4 + (start % 5);
  });
}

async function checkPatrol(play, fleet) {
  // Walk both axes of the central crossing. Never pass a vehicle ID to
  // the game. Each scan uses the actual camera, proxy and current poses.
  const scans = Array.from({ length: 50 }, (_, i) => 120 + i * 12);
  const { checkpoints, samples } = await play(
    'patrol',
    [
      ...tap('right', 2, 94),
      ...tap('left', 140, 167),
      ...tap('right', 180, 234),
      ...tap('left', 260, 287),
      ...tap('up', 307, 334),
      ...tap('down', 367, 421),
      ...tap('up', 441, 468),
      ...scans.flatMap((t) => [
        ...tap('pick', t),
        ...tap('divert', t + 1),
        ...tap('divert', t + 5),
      ]),
    ],
    720,
    scans.flatMap((t) => [t, t + 1, t + 5]),
    { stride: 6, bundle: logic ? baseBundle : idBundle, shots: scans },
  );
  const selected = new Set();
  const diverted = new Set();
  const longer = new Set();
  const lastLeg = new Set();
  const distances = [];
  const pixels = [];
  for (const [i, tick] of scans.entries()) {
    const [a, b, c] = checkpoints.slice(3 * i, 3 * i + 3);
    const { key } = a.manifest;
    const pose = a.selectedPose;
    const { routeNodes, nextClosure, etaSec } = a.liveRoute;
    assert.equal(a.tick, tick);
    assert.equal(a.state.pickCount, i + 1);
    assert.deepEqual(a.manifest, fleet[pose.id].manifest);
    assert.deepEqual(b.manifest, a.manifest);
    assert.deepEqual(c.manifest, a.manifest);
    assert.deepEqual(a.closed, []);
    assert.deepEqual(c.closed, []);
    assert.deepEqual(c.liveRoute.routeNodes, routeNodes);
    const distance = Math.hypot(a.state.x / 10 - pose.x, a.state.z / 10 - pose.z);
    assert.ok(distance <= 20, 'Scan outside 20 m at ' + tick);
    distances.push(distance);
    selected.add(key);
    if (!logic) {
      const count = idPixels(samples[i]).counts.get(pose.id + 1) ?? 0;
      assert.ok(count >= 4, 'Occluded scan of ' + key + ' at ' + tick);
      pixels.push(count);
    }
    assert.ok(etaSec > 0 && !a.liveRoute.blocked);
    if (pose.to === pose.goal) {
      // No future edge on this leg. The occupied lane must stay open.
      assert.equal(nextClosure, null);
      assert.deepEqual(b.closed, []);
      lastLeg.add(key);
      continue;
    }
    const edges = routeEdges(routeNodes);
    assert.equal(nextClosure, edges.find((edge) => bridges.includes(edge)) ?? edges[0]);
    assert.deepEqual(b.closed, [nextClosure]);
    assert.ok(!b.liveRoute.blocked && b.liveRoute.etaSec > 0);
    assert.equal(b.liveRoute.routeNodes[0], pose.to);
    assert.equal(b.liveRoute.routeNodes.at(-1), pose.goal);
    assert.ok(!routeEdges(b.liveRoute.routeNodes).includes(nextClosure));
    assert.notDeepEqual(b.liveRoute.routeNodes, routeNodes);
    if (a.manifest.isOilTanker || a.orderStatus.arrivedTick !== null) continue;
    assert.equal(pose.goal, a.manifest.destinationNode);
    diverted.add(key);
    if (b.liveRoute.routeNodes.length > routeNodes.length) {
      assert.ok(b.liveRoute.etaSec > etaSec);
      longer.add(key);
    } else {
      assert.equal(b.liveRoute.routeNodes.length, routeNodes.length);
      assert.ok(b.liveRoute.etaSec <= etaSec);
    }
  }
  assert.ok(diverted.size >= 20, 'Need 20 distinct undelivered trucks');
  assert.ok(longer.size > 0 && longer.size < diverted.size);
  assert.ok(lastLeg.size > 0);
  return {
    scans: scans.length,
    distinct: selected.size,
    diverted: [...diverted].sort(),
    longer: [...longer].sort(),
    lastLeg: lastLeg.size,
    maxDistance: Math.max(...distances),
    minSelectedPixels: logic ? null : Math.min(...pixels),
  };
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
        assert.equal(c.landmarks.lantern, c.landmarks.resident.includes('east-pier-lighthouse'));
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

  const terminalInput = (tick) =>
    [
      'pick',
      'track',
      'view',
      'oil',
      'bridge',
      'blockAll',
      'divert',
      'ignite',
      'strike',
      'save',
      'right',
    ].flatMap((action) => tap(action, tick));
  const mission = [
    ...tap('bridge', 40),
    ...tap('right', 120, 304),
    ...tap('ignite', 560),
    ...tap('left', 580, 672),
    ...tap('strike', 655), // miss, still too far
    ...tap('strike', 678), // near, one tick before ready
    ...tap('strike', 679),
    ...tap('strike', 710), // a second swing cannot farm the same wave
    ...tap('right', 720, 812),
    ...tap('save', 1000),
    ...tap('ignite', 2740),
    ...terminalInput(2750),
  ];
  const full = await play(
    'harbor-lit',
    mission,
    2800,
    [39, 40, 539, 540, 560, 655, 678, 679, 710, 899, 1000, 2740, 2800],
    { stride: 20, shots: [540, 660, 700, 1800] },
  );
  const [
    open,
    closed,
    quiet,
    warning,
    early,
    far,
    cooling,
    hit,
    repeat,
    safe,
    middle,
    victory,
    end,
  ] = full.checkpoints;
  assert.deepEqual(open.sounds.counts, { barrier: 0, repel: 0, bell: 0, ignition: 0 });
  assert.deepEqual(cooling.sounds.counts, { barrier: 1, repel: 0, bell: 0, ignition: 0 });
  assert.deepEqual(middle.sounds.counts, { barrier: 1, repel: 1, bell: 0, ignition: 0 });
  assert.deepEqual(end.sounds.counts, { barrier: 1, repel: 1, bell: 1, ignition: 1 });
  assert.equal(quiet.raid, null);
  assert.equal(warning.raid.remaining, 360);
  assert.equal(warning.raid.wave, 1);
  assert.ok(far.raid.distance > 18 && far.raid.remaining > 0);
  assert.equal(far.state.repelled, 0);
  assert.equal(far.strikeCooldown, 24);
  assert.ok(cooling.raid.distance <= 18);
  assert.equal(cooling.strikeCooldown, 1);
  assert.equal(cooling.state.repelled, 0);
  assert.equal(hit.state.repelled, 1);
  assert.equal(hit.raid, null);
  assert.equal(hit.state.lastStrikeTick, 679);
  assert.equal(repeat.state.repelled, 1);
  assert.equal(safe.state.hp, 3);
  assert.equal(victory.result, 'won');
  assert.equal(end.state.hp, 1);
  assert.equal(end.tick, 2740);
  assert.ok(end.distanceToLight <= 22);
  compareResumed(victory, end);
  assert.deepEqual(end.camera, victory.camera);
  assert.equal(checkpoint(full.profile.saveText).state.ignited, 0, 'no saves after game over');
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
  assert.deepEqual(resumed.checkpoints[0].sounds.counts, {
    barrier: 0,
    repel: 0,
    bell: 1,
    ignition: 1,
  });

  const blocked = await play(
    'blockade',
    [...tap('blockAll', 10), ...tap('right', 120, 304), ...tap('ignite', 1800)],
    2800,
    [10, 1800, 2800],
    { stride: 20 },
  );
  assert.equal(blocked.checkpoints[1].result, 'guard');
  assert.ok(blocked.checkpoints[1].distanceToLight <= 22);
  for (const c of blocked.checkpoints) {
    assert.deepEqual(c.sounds.counts, { barrier: 1, repel: 0, bell: 0, ignition: 0 });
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

  // No inputs at all until the third missed attack. Orders continue off screen.
  // Give the new west GLB ten rendered frames after restart. With just two,
  // the final image could precede its asynchronous mount on either host.
  const idle = await play(
    'idle',
    [...terminalInput(2701), ...tap('restart', 2850)],
    2900,
    [898, 899, 900, 1799, 2698, 2699, 2800, 2900],
    { stride: 5, shots: [880, 2700] },
  );
  const [lastChance, missed, next, second, danger, lost, frozen, fresh] = idle.checkpoints;
  assert.deepEqual(
    idle.checkpoints.slice(0, 6).map((c) => c.state.hp),
    [3, 2, 2, 1, 1, 0],
  );
  assert.equal(lastChance.raid.remaining, 2);
  assert.equal(missed.raid, null);
  assert.equal(next.raid, null);
  assert.equal(second.state.repelled, 0);
  assert.equal(danger.result, 'guard');
  assert.equal(lost.result, 'lost');
  assert.equal(lost.tick, 2699);
  assert.equal(lost.state.x, -1280);
  assert.equal(lost.stock, 1);
  assert.equal(lost.state.ignited, 0);
  compareResumed(lost, frozen);
  assert.deepEqual(frozen.camera, lost.camera);
  assert.equal(fresh.result, 'guard');
  assert.equal(fresh.state.hp, 3);
  assert.ok(fresh.tick > 0 && fresh.tick <= 50);
  assert.equal(fresh.stock, 0);
  assert.equal(fresh.arrival, null);
  if (!logic) assert.deepEqual(fresh.landmarks.resident, ['west-pier-refinery']);

  // Isolate the position check: the same oil is already available for all
  // three attempts. Track a west bank truck while walking east. On victory
  // the east model must be mounted even though the simulation is frozen.
  const approach = await play(
    'east-approach',
    [
      ...tap('ignite', 1400),
      ...tap('pick', 1410),
      ...tap('track', 1412),
      ...tap('right', 1500, 1669),
      ...tap('ignite', 1666),
      ...tap('ignite', 1668),
    ],
    1780,
    [1400, 1666, 1668, 1780],
    { stride: 10, shots: [1400] },
  );
  const [remote, outside, inside, litTower] = approach.checkpoints;
  assert.deepEqual([remote.stock, remote.state.x, remote.result], [1, -1280, 'guard']);
  assert.equal(remote.state.ignited, 0);
  assert.deepEqual(outside.sounds.counts, { barrier: 0, repel: 0, bell: 1, ignition: 0 });
  assert.ok(outside.distanceToLight > 22 && outside.distanceToLight < 23);
  assert.equal(outside.state.ignited, 0);
  assert.ok(outside.state.tracking && outside.focus[0] < -100);
  assert.notEqual(outside.manifest.key, 'oil-001');
  assert.ok(inside.distanceToLight <= 22);
  assert.equal(inside.state.ignited, 1668);
  assert.equal(inside.result, 'won');
  assert.deepEqual(inside.focus, [128, 0]);
  assert.equal(litTower.tick, inside.tick);
  assert.equal(litTower.manifest.key, outside.manifest.key);
  if (!logic) {
    assert.deepEqual(outside.landmarks.resident, ['west-pier-refinery']);
    assert.deepEqual(litTower.landmarks.resident, ['east-pier-lighthouse']);
    assert.equal(litTower.landmarks.lantern, true);
  }

  const lethal = await play(
    'lost',
    [...tap('right', 120, 304), ...tap('ignite', 2699), ...tap('ignite', 2720)],
    2740,
    [2698, 2699, 2740],
    { stride: 20 },
  );
  const [atLight, killed, tooLate] = lethal.checkpoints;
  assert.ok(atLight.distanceToLight <= 22 && atLight.stock === 1 && atLight.state.hp === 1);
  assert.deepEqual([killed.result, killed.state.hp, killed.state.ignited], ['lost', 0, 0]);
  compareResumed(killed, tooLate);

  const results = (report.hosts[host] = {
    backend: full.profile.backend,
    totalAgents: init.totalAgents,
    buildings: init.city.totalBuildings,
    defense: {
      missedHealth: [lastChance, missed, second, lost].map((c) => c.state.hp),
      farHitCount: far.state.repelled,
      cooldownHitCount: cooling.state.repelled,
      repelled: hit.state.repelled,
      westIgnition: remote.state.ignited,
      nearIgnition: inside.state.ignited,
      victory: end.result,
      defeat: lost.result,
      lostTick: lost.tick,
      restart: fresh.result,
    },
    orders: init.fleet.length,
    patrol: await checkPatrol(play, init.fleet),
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
  const walkers = ids.checkpoints.at(-1).pedestrians;
  assert.ok(walkers.moving > 6000 && walkers.trips > 500);
  assert.ok(walkers.drawn > 500 && walkers.drawn < walkers.moving);
  const frames = ids.samples.map((png, i) => {
    const c = ids.checkpoints[i];
    assert.equal(c.tick, shots[i]);
    assert.ok(Math.hypot(...c.focus) < 2);
    assert.equal(c.city.residentBuildings, c.city.totalBuildings);
    assert.deepEqual(c.landmarks.resident, ['east-pier-lighthouse', 'west-pier-refinery']);
    assert.deepEqual(c.visibleGates, [9]);
    const pixels = countUnoccludedIds(png, 4);
    assert.deepEqual([pixels.width, pixels.height], [640, 400]);
    assert.ok(pixels.vehiclesVisible >= 20 && pixels.walkersVisible > 0);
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
    pedestrians: walkers,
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
  'patrol',
  'defense',
  'blockedGates',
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
    'nearby trucks diverted',
    r.patrol.diverted.length,
    ...(r.visibility ? ['visible min', r.visibility.min] : []),
  );
}
