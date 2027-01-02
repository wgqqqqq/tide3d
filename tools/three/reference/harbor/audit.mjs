// Fail closed before using any timing samples. The comparison runs the actual
// mission once with frame readback and once per timing round without it.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { decodePngRgb } from './pixels.mjs';
import { levels, shots, ticks } from './mission.mjs';

export const sha = (value) => createHash('sha256').update(value).digest('hex');

export function sameState(reference, actual, label = 'harbor') {
  if (reference === actual) return;
  if (typeof reference === 'number' && typeof actual === 'number') {
    assert.ok(Math.abs(reference - actual) <= 1e-9, label + ' ' + reference + ' != ' + actual);
    return;
  }
  if (!reference || !actual || typeof reference !== 'object' || typeof actual !== 'object') {
    assert.equal(actual, reference, label);
    return;
  }
  assert.equal(Array.isArray(actual), Array.isArray(reference), label);
  assert.deepEqual(Object.keys(actual).sort(), Object.keys(reference).sort(), label);
  for (const key of Object.keys(reference)) {
    // Per-process texture object names are random. Compare the underlying
    // contentVersion, size, lease count and every other field.
    if (key === 'uuid' && label.includes('.pack.textures.items.')) continue;
    sameState(reference[key], actual[key], label + '.' + key);
  }
}

export function pixelDifference(left, right) {
  const a = decodePngRgb(left),
    b = decodePngRgb(right);
  for (const image of [a, b]) {
    assert.equal(image.width, 640);
    assert.equal(image.height, 400);
  }
  const count = a.width * a.height;
  let sum = 0,
    max = 0,
    changed = 0;
  for (let i = 0; i < count; i++) {
    let d = 0;
    for (let c = 0; c < 3; c++) {
      const diff = Math.abs(a.pixels[i * a.bpp + c] - b.pixels[i * b.bpp + c]);
      sum += diff;
      d = Math.max(d, diff);
    }
    max = Math.max(max, d);
    if (d > 16) changed++;
  }
  return { mae: sum / (3 * count), max, above16: changed / count };
}

export function comparePixels(left, right, pair) {
  const stats = pixelDifference(left, right);
  const { max } = stats;
  if (pair === 'AB') assert.equal(max, 0, 'WebGL2 simulation switch changed pixels');
  else if (pair === 'CD') assert.ok(max <= 1, 'Metal/WebGPU difference ' + max);
  else {
    assert.equal(pair, 'AC');
    assert.ok(
      stats.mae < 2 && stats.above16 < 0.025,
      'WebGL2/WebGPU mismatch ' + JSON.stringify(stats),
    );
  }
  return stats;
}

export function checkSave(text, population) {
  const slot = JSON.parse(text).levels.harbor.tideHarbor;
  assert.equal(slot.version, 4);
  assert.equal(slot.state.selectedKey, 'veh-0259');
  const { vehicles, walkers, cargo } = slot.systems;
  const road = JSON.parse(vehicles),
    foot = JSON.parse(walkers),
    book = JSON.parse(cargo);
  for (const [flow, nodes, edges, n] of [
    [road, 25, 40, 480],
    [foot, 100, 180, population - 480],
  ]) {
    assert.equal(flow.tick, 1000);
    assert.equal(flow.graph.nodes.length, nodes);
    assert.equal(flow.graph.edges.length, edges);
    assert.equal(flow.agents.length, n);
    assert.equal(new Set(flow.agents.map((a) => a.key)).size, n);
  }
  assert.equal(road.closed, 22);
  const { sites, orders } = JSON.parse(book.plan);
  assert.equal(sites.length, 6);
  assert.equal(orders.length, 480);
  assert.equal(book.records.length, 480);
  const fleet = new Map(road.agents.map((a) => [a.key, a]));
  const balance = new Map(sites.map((s) => [s.id, 0]));
  for (const [i, order] of orders.entries()) {
    const row = book.records[i];
    assert.equal(row.order, order.id);
    assert.equal(order.quantity, 1);
    assert.ok(fleet.delete(order.carrier));
    assert.ok(row.sample[0] > 0 && row.sample[0] <= 1000);
    if (row.arrived) balance.set(order.to, balance.get(order.to) + 1);
    else assert.equal(row.sample[0], 1000);
  }
  assert.deepEqual(book.stock, [...balance.values()]);
  return sha(text);
}

export function checkTrial(group, run, population, manifest, audit) {
  const { profile: p, harbor: h } = run;
  assert.deepEqual(run.diagnostics, []);
  assert.equal(p.three, '188');
  assert.equal(p.frames, ticks);
  assert.equal(p.width, 640);
  assert.equal(p.height, 400);
  assert.equal(p.backend, { A: 'WebGL2', B: 'WebGL2', C: 'WebGPU', D: 'Metal' }[group]);
  assert.ok(p.adapter && p.adapter !== p.backend, 'Missing device identity');
  if (group !== 'D') {
    assert.ok(p.browser);
    assert.deepEqual(
      p.services,
      group === 'A'
        ? { createDelivery: 0, createNetwork: 0 }
        : { createDelivery: 1, createNetwork: 3 },
    );
  }
  for (const name of ['stepMs', 'cpuMs', 'queueMs', 'calls', 'triangles']) {
    assert.equal(p[name].length, ticks, name);
    assert.ok(
      p[name].every((v) => Number.isFinite(v) && v >= 0),
      name,
    );
  }
  for (let i = 0; i < ticks; i++) {
    assert.ok(p.queueMs[i] >= p.cpuMs[i] && p.queueMs[i] > 0, 'Queue did not include submission');
    assert.ok(p.cpuMs[i] + 0.001 >= p.stepMs[i], 'CPU did not include gameplay');
    assert.ok(p.calls[i] > 0 && p.triangles[i] > 0, 'Missing draw');
  }
  assert.equal(h.totalAgents, population);
  assert.equal(h.city.totalBuildings, 380);
  assert.equal(h.bc7ArchiveBytes, 196763);
  assert.equal(h.tick, 1590);
  assert.equal(h.result, 'won');
  assert.equal(h.state.ignited, 1590);
  assert.equal(h.state.repelled, 1);
  assert.equal(h.state.hp, 3);
  assert.equal(h.arrival, 1311);
  assert.equal(h.stock, 1);
  assert.equal(h.manifest.key, 'veh-0259');
  assert.deepEqual(h.orderStatus, { arrivedTick: 1505, destinationStock: 64 });
  assert.equal(h.violations, 0);
  assert.deepEqual(h.sounds.counts, { barrier: 2, repel: 1, bell: 1, ignition: 1 });
  assert.ok(h.landmarks.lantern);
  assert.equal(manifest.entries.length, 5);
  for (const item of manifest.entries) {
    const { requests, bytesRead, failures } = h.landmarks.pack.host[item.id];
    assert.equal(requests, 1);
    assert.equal(bytesRead, item.bytes);
    assert.equal(failures, 0);
  }
  assert.deepEqual(
    p.checkpoints.map((c) => c.tick),
    audit ? levels : [],
  );
  assert.equal(run.samples?.length || 0, audit ? shots.length : 0);
  const saveHash = checkSave(run.saveText, population);
  if (audit) checkMission(p, population);
  return saveHash;
}

function checkMission(p, population) {
  const states = new Map();
  for (const { tick, frame, scene, harbor: h, shadowTriangles } of p.checkpoints) {
    assert.equal(frame, tick);
    assert.equal(h.tick, Math.min(1590, tick));
    assert.equal(h.violations, 0);
    assert.deepEqual(h.visibleGates, h.closed);
    assert.deepEqual(h.city.failures, []);
    assert.equal(h.city.cleanupErrors, 0);
    assert.equal(h.landmarks.error, null);
    assert.deepEqual(h.landmarks.stream.failures, []);
    assert.equal(h.landmarks.stream.cleanupErrors, 0);
    assert.ok(h.pedestrians.moving > 0);
    assert.ok(
      scene.lights.some(
        ([kind, , , shadow, size]) => kind === 'DirectionalLight' && shadow && size === 1024,
      ),
    );
    if (p.backend === 'WebGL2')
      assert.ok(shadowTriangles > 0 && shadowTriangles < p.triangles[frame - 1]);
    states.set(tick, h);
  }
  const at = (tick) => states.get(tick);
  assert.deepEqual(at(120).closed, [1, 5, 9, 13, 17]);
  assert.equal(at(120).liveRoute.blocked, true);
  assert.equal(at(120).liveRoute.etaSec, null);
  assert.deepEqual(at(180).closed, []);
  assert.equal(at(240).manifest.key, 'veh-0259');
  assert.deepEqual(at(240).liveRoute.routeNodes, [7, 2]);
  assert.deepEqual(at(245).liveRoute.routeNodes, [7, 6, 1, 2]);
  assert.ok(at(245).liveRoute.etaSec > at(240).liveRoute.etaSec);
  assert.equal(at(330).state.tracking, true);
  assert.equal(at(400).state.tracking, false);
  assert.equal(at(540).state.repelled, 0);
  assert.equal(at(540).strikeCooldown, 14);
  assert.equal(at(555).state.lastStrikeTick, 555);
  assert.equal(at(555).state.repelled, 1);
  for (const [tick, view] of [
    [735, 'STREET'],
    [815, 'QUAY'],
    [910, 'MAP'],
  ])
    assert.equal(at(tick).camera.view, view);
  assert.equal(at(735).pedestrians.drawn, population - 480);
  assert.ok(at(910).pedestrians.drawn < population - 480);
  assert.equal(at(1300).arrival, null);
  assert.equal(at(1300).state.ignited, 0);
  assert.equal(at(1350).stock, 1);
  assert.ok(at(1350).distanceToLight > 22);
  assert.equal(at(1350).state.ignited, 0);
  assert.equal(at(1500).orderStatus.arrivedTick, null);
  assert.equal(at(1505).orderStatus.arrivedTick, 1505);
  assert.ok(at(1505).orderStatus.destinationStock > at(1500).orderStatus.destinationStock);
  assert.ok(at(1585).distanceToLight <= 22);
  assert.equal(at(1585).result, 'guard');
  assert.equal(at(1590).result, 'won');
  assert.equal(at(1600).landmarks.lantern, true);
}
