// Same business bundle for every process. All decisions, including save,
// use public actions. No view object or live simulation crosses a boundary.
import assert from 'node:assert/strict';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { hash } from '../../agent/archive.mjs';
import { pipelineCosts } from '../../agent/frame-costs.mjs';
import { build, run, engineId } from '../../agent/host.mjs';
import { launch } from '../../compare/browser.mjs';
import { difference, summary } from '../../compare/frame-metrics.mjs';
import { pixels } from '../../agent/pixels.mjs';

const out = process.argv[2] || 'target/r58/oil';
const depth = process.argv[3] === 'serial' ? undefined : Number(process.argv[3] ?? 3);
if (depth !== undefined) assert([1, 2, 3].includes(depth));
await mkdir(out, { recursive: true });
const { bundle, buildId } = await build('examples/last-oil/main.ts');
const report = { engineId: engineId(), buildId, runs: {}, crossHost: {} };
const hosts = ['macos', 'web'];
const points = [2100, 5700, 9300, 10800];
const probes = [200, 1400, 2100, 3000, 4160, 4300, 5700, 8000, 9000, 9300, 10200, 10800];
function inputs(route) {
  const events = [];
  function tap(action, tick, end = tick + 1) {
    events.push({ tick, action, pressed: true }, { tick: end, action, pressed: false });
  }
  if (route !== 'direct') tap('bridge', 2);
  if (route === 'reopen' || route === 'closed') tap('north', 3);
  if (route === 'reopen') tap('bridge', 4200);
  if (route !== 'defeat') {
    for (let i = 0; i < 11; i++) {
      if (i) tap([1, 2].includes(i % 4) ? 'right' : 'left', i * 900 + 5, i * 900 + 165);
      tap('strike', i * 900 + 660);
    }
    tap('track', 2510);
    tap('track', 2650);
    tap('ignite', 210);
    tap('ignite', 9450);
  }
  for (const tick of points) tap('save', tick);
  return events.sort((a, b) => a.tick - b.tick);
}

const shots = new Map();
async function play(host, route, from = 0, end = 10800, saveText) {
  const name = host + '-' + route + (from || end !== 10800 ? '-' + from + '-' + end : '');
  const events = inputs(route)
    .filter((e) => e.tick > from && e.tick <= end)
    .map((e) => ({ ...e, tick: e.tick - from }));
  const ticks = end - from;
  const stepsPerFrame = route === 'reopen' && ticks === 10800 ? 1 : 30;
  const levelTicks = probes.filter((t) => t > from && t <= end).map((t) => t - from);
  const {
    profile: p,
    png,
    diagnostics,
  } = await run({
    bundle,
    host,
    seed: 42,
    headless: false,
    capture: true,
    events,
    ticks,
    levelTicks,
    frames: ticks / stepsPerFrame,
    stepsPerFrame,
    saveSlot: 'last-oil.v2',
    saveText,
  });
  assert.deepEqual(diagnostics, []);
  assert.equal(p.backend, host === 'macos' ? 'Metal' : 'WebGPU');
  assert.equal(p.cpuMs.samples.length, ticks / stepsPerFrame);
  assert.ok(p.lastFrame.draws && p.lastFrame.triangles);
  assert.deepEqual(p.boundInstances, { frames: p.frames, min: 1000, max: 1000 });
  const states = p.checkpoints.map(({ state }) => state.components.watch);
  const last = states.at(-1);
  assert.equal(last.tick, route === 'defeat' ? 2699 : end);
  assert.ok(last.stream.loaded > 0);
  assert.equal(last.market.floor, 1);
  assert.ok(last.market.tracked.trips > 0);
  for (const w of states) {
    assert.equal(w.carrier.key, 'truck-0');
    assert.equal(w.violations, 0);
    assert.equal(w.market.tick, w.tick);
    assert.equal(w.market.visible, 1000);
    assert.equal(w.market.violations, 0);
    // After defeat the clock stops. Subsequent explicit inspections of the
    // same tick then accumulate their own single-actor readback costs.
    if (w.result !== 'lost') assert.equal(w.market.poseBytes, 0);
    assert.equal(w.market.tracked.key, 'porter-23');
    assert.equal(w.market.summaryBytes, 72);
    assert.deepEqual(w.market.failures, []);
    assert.equal(w.stock, Number(!!w.arrival));
    assert.ok(!w.ignited || (w.ignited >= w.arrival && w.stock));
    assert.ok(w.stream.peakBytes <= w.stream.budgetBytes);
    assert.deepEqual(w.stream.failures, []);
    assert.equal(w.stream.cleanupErrors, 0);
    if (route === 'reopen' && w.tick === 9300) assert.ok(w.carrierVisible && w.stock === 1);
    if (route === 'reopen' && w.tick === 2100) {
      assert.ok(w.stranded > 0 && !w.carrierVisible && !w.stream.far.includes('-1,0'));
    }
  }
  if (end === 10800) {
    const loss = route === 'defeat' || route === 'closed';
    assert.equal(last.result, route === 'defeat' ? 'lost' : route === 'closed' ? 'dark' : 'lit');
    assert.equal(last.stock, loss ? 0 : 1);
    assert.equal(last.hp, route === 'defeat' ? 0 : 3);
  }
  const save = JSON.parse(p.saveText).levels.watch.shift;
  assert.equal(save.version, 2);
  assert.deepEqual(Object.keys(save.systems).sort(), ['cargo', 'cars', 'people', 'porters']);
  assert.equal(save.state.ignited, last.ignited);
  const file = join(out, name + '.save');
  await writeFile(file, p.saveText);
  await writeFile(join(out, name + '.png'), png);
  shots.set(name, png);
  report.runs[name] = {
    backend: p.backend,
    adapter: p.adapter,
    browser: p.browser,
    ticks,
    frames: p.frames,
    stepsPerFrame,
    cpu: summary(p.cpuMs.samples),
    completion: summary(p.queueMs.samples),
    overBudget: p.queueMs.samples.filter((ms) => ms > 1000 / 60).length,
    over25: p.queueMs.samples.filter((ms) => ms > 25).length,
    matrix: p.matrixMs ? summary(p.matrixMs.samples) : null,
    boundInstances: p.boundInstances,
    renderBundles: p.renderBundles ?? null,
    world: {
      retained: p.lastFrame.worldRetained,
      rebuilt: p.lastFrame.worldRebuilds,
      classified: p.lastFrame.worldClassified,
      geometryReused: p.lastFrame.geometryReused,
      instancePacketBytes: p.lastFrame.worldBytes,
    },
    lastDraws: p.lastFrame.draws,
    lastTriangles: p.lastFrame.triangles,
    bytes: Buffer.byteLength(p.saveText),
    sha256: hash(p.saveText),
    states,
  };
  console.log(
    name,
    p.frames,
    last.result,
    last.arrival,
    last.stock,
    last.stream.peakBytes,
    hash(p.saveText).slice(0, 12),
  );
  return { text: await readFile(file, 'utf8'), last, states };
}

function same(a, b) {
  assert.equal(hash(a.text), hash(b.text), 'World checkpoint diverged');
}
const controls = new Map();
for (const route of ['direct', 'detour', 'closed', 'defeat', 'reopen']) {
  const a = await play(hosts[0], route);
  const b = await play(hosts[1], route);
  same(a, b);
  controls.set(route, a);
}
const times = ['direct', 'detour', 'reopen'].map((r) => controls.get(r).last.arrival);
assert.ok(times[0] < times[1] && times[0] < times[2]);
assert.ok(controls.get('detour').states.some((w) => w.carrier.z < -5));
const full = controls.get('reopen');
for (const start of [0, 1]) {
  let from = 0,
    previous;
  for (const [index, end] of points.entries()) {
    const replay = await play(hosts[(start + index) % 2], 'reopen', from, end, previous?.text);
    const expected = full.states.find((w) => w.tick === end);
    for (const field of [
      'x',
      'hp',
      'strike',
      'repel',
      'stock',
      'arrival',
      'stranded',
      'ignited',
      'result',
    ])
      assert.equal(replay.last[field], expected[field], field);
    // Save identity, directed lane, longitudinal progress and trips are exact.
    // Host JSON transports may differ in the last bit of derived coordinates.
    const { x, z, ...tracked } = replay.last.market.tracked;
    const { x: ex, z: ez, ...reference } = expected.market.tracked;
    assert.deepEqual(tracked, reference);
    for (const [a, b] of [
      [x, ex],
      [z, ez],
    ]) {
      const delta = Math.abs(a - b);
      assert.ok(delta <= 4 * Number.EPSILON * Math.max(1, Math.abs(b)));
      report.maxPositionDelta = Math.max(report.maxPositionDelta ?? 0, delta);
    }
    previous = replay;
    from = end;
  }
  same(previous, full);
}
// Resume a win, reset it, save a new watch and verify that no old fleets,
// closures or deliveries survived the in-process level transition.
for (const host of hosts) {
  const result = await run({
    bundle,
    host,
    headless: false,
    seed: 42,
    ticks: 61,
    frames: 61,
    levelTicks: [1, 2, 61],
    saveSlot: 'last-oil.v2',
    saveText: full.text,
    events: [
      { tick: 2, action: 'restart', pressed: true },
      { tick: 3, action: 'restart', pressed: false },
      { tick: 61, action: 'save', pressed: true },
    ],
  });
  assert.deepEqual(result.diagnostics, []);
  const [won, reset, next] = result.profile.checkpoints.map((c) => c.state.components.watch);
  assert.equal(won.result, 'lit');
  assert.equal(reset.tick, 0);
  assert.equal(reset.market.tick, 0);
  assert.equal(reset.market.tracked.trips, 0);
  assert.equal(next.market.tick, next.tick);
  assert.deepEqual(result.profile.boundInstances, { frames: 61, min: 1000, max: 1000 });
  assert.deepEqual(
    [next.tick, next.stock, next.arrival, next.closed, next.blocked, next.ignited],
    [59, 0, null, false, false, 0],
  );
  assert.equal(JSON.parse(result.profile.saveText).levels.watch.shift.state.ignited, 0);
  (report.restart ??= {})[host] = [won.tick, reset.tick, next.tick];
}
const browser = await launch();
try {
  const page = await browser.newPage();
  for (const [name, data] of shots) {
    if (!name.startsWith('macos-')) continue;
    const key = name.slice(6);
    const diff = difference(await pixels(page, shots.get('web-' + key)), await pixels(page, data));
    report.crossHost[key] = diff;
    assert.ok(diff.mae < 3, JSON.stringify({ key, diff }));
  }
} finally {
  await browser.close();
}
// Repeat the continuous mission through the bounded queue. Use the serial
// run above as the oracle for every checkpoint, the final save and pixels.
if (depth) {
  report.pipeline = {};
  const order = process.argv[4] === 'reverse' ? hosts.toReversed() : hosts;
  for (const host of order) {
    const name = host + '-reopen';
    const reference = report.runs[name];
    const { profile: p, png, diagnostics } = await run({
      bundle,
      host,
      seed: 42,
      ticks: reference.ticks,
      frames: reference.frames,
      headless: false,
      events: inputs('reopen'),
      levelTicks: probes,
      capture: true,
      saveSlot: 'last-oil.v2',
      maxInFlight: depth,
    });
    assert.deepEqual(diagnostics, []);
    assert.deepEqual(p.boundInstances, reference.boundInstances);
    assert.equal(p.backend, reference.backend);
    assert.equal(p.cpuMs.samples.length, reference.frames);
    assert.equal(hash(p.saveText), reference.sha256);
    assert.equal(hash(png), hash(shots.get(name)));
    assert.deepEqual(p.checkpoints.map(({ state }) => state.components.watch), reference.states);
    report.pipeline[host] = {
      ...pipelineCosts(p),
      save: hash(p.saveText),
      png: hash(png),
      drawHash: hash(JSON.stringify(p.draws)),
      triangleHash: hash(JSON.stringify(p.triangles)),
    };
  }
  for (const field of ['drawHash', 'triangleHash'])
    assert.equal(report.pipeline.macos[field], report.pipeline.web[field]);
}
assert.equal(engineId(), report.engineId);
await writeFile(join(out, 'summary.json'), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report.crossHost));
