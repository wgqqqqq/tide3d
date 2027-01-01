import assert from 'node:assert/strict';
import test from 'node:test';
import { png } from '../../compare/frame-metrics.mjs';
import { RoadNetwork, NetworkFlow, Delivery } from './harbor/network.mjs';
import { sameState, comparePixels } from './harbor/audit.mjs';
import { summarize } from './harbor/statistics.mjs';
import { ticks, trial } from './harbor/mission.mjs';

const road = () =>
  new RoadNetwork({
    nodes: [
      { x: 0, z: 0 },
      { x: 10, z: 0 },
      { x: 10, z: 10 },
      { x: 20, z: 0 },
    ],
    edges: [
      [0, 1],
      [2, 1],
      [1, 3],
    ],
  });
const agents = [
  { id: 'z', from: 0, to: 1, goal: 3, progress: 8.98, speed: 6 },
  { id: 'a', from: 2, to: 1, goal: 3, progress: 8.98, speed: 6 },
];
const opts = { agents, gap: 1, offset: 0.25 };

test('oldest equal requests at one intersection use the stable key, including across reordering', () => {
  const first = new NetworkFlow(road(), opts);
  const second = new NetworkFlow(road(), { ...opts, agents: agents.toReversed() });
  for (const flow of [first, second]) {
    flow.step();
    assert.equal(flow.get('a').to, 3);
    assert.equal(flow.get('z').to, 1);
    assert.equal(flow.stats.waiting, 1);
  }
  assert.equal(first.snapshot(), second.snapshot());
  const copy = new NetworkFlow(road(), { ...opts, agents: agents.toReversed() }, first.snapshot());
  for (let i = 0; i < 150; i++) {
    first.step();
    copy.step();
  }
  assert.equal(first.snapshot(), copy.snapshot());
  assert.throws(
    () => new NetworkFlow(road(), opts, first.snapshot().replace('"key":"a"', '"key":"missing"')),
    /agent/,
  );
  assert.throws(
    () =>
      new NetworkFlow(
        road(),
        opts,
        first.snapshot().replace(/"lane":\d+,"previous"/, '"lane":188,"previous"'),
      ),
    /motion/,
  );
});

test('lane buckets read each immediate predecessor once regardless of density', () => {
  for (const count of [16, 64, 256, 1024]) {
    const graph = new RoadNetwork({
      nodes: [
        { x: 0, z: 0 },
        { x: 4096, z: 0 },
      ],
      edges: [[0, 1]],
    });
    const flow = new NetworkFlow(graph, {
      gap: 1,
      agents: Array.from({ length: count }, (_, i) => ({
        id: String(i),
        from: 0,
        to: 1,
        goal: 1,
        progress: 2 + i * 2,
        speed: 5,
      })),
    });
    let reads = 0;
    flow.ahead = new Proxy(flow.ahead, {
      get(array, key) {
        reads++;
        return array[key];
      },
    });
    flow.step();
    assert.equal(reads, count);
    assert.equal(flow.moving, count);
  }
});

test('reordering the same closed set does not replan, opening and closing a different branch does', () => {
  const graph = road();
  assert.deepEqual(graph.path(0, 3, []), [0, 1, 3]);
  assert.deepEqual(graph.path(0, 3, [2, 1]), []);
  const preview = graph.detourPreview;
  assert.deepEqual(graph.path(0, 3, [1, 2, 1]), []);
  assert.equal(preview, graph.detourPreview);
  assert.deepEqual(graph.path(0, 3, [1, 1]), [0, 1, 3]);
  assert.deepEqual(graph.path(2, 3, [0]), [2, 1, 3]);
  assert.deepEqual(graph.path(0, 3, []), [0, 1, 3]);
  assert.throws(() => graph.path(0, 3, [3]), /closed edge/);
  const flow = new NetworkFlow(graph, opts);
  assert.equal(flow.step([1, 2]).stranded, 2);
  assert.deepEqual(JSON.parse(flow.snapshot()).closed, [1, 2]);
  assert.equal(flow.step([2, 1, 1]).rerouted, 0);
  assert.equal(flow.step([]).stranded, 0);
});

const plan = {
  sites: [
    { id: 'from', x: 0, z: 0, radius: 2, stock: 2 },
    { id: 'to', x: 20, z: 0, radius: 2, stock: 0 },
  ],
  orders: agents.map(({ id }) => ({ id, carrier: id, from: 'from', to: 'to', quantity: 1 })),
};
test('offscreen motion signs one receipt per shipment, restores stock, and rejects forged balances', () => {
  const flow = new NetworkFlow(road(), opts),
    book = new Delivery(plan);
  const far = { minX: 30, minZ: 30, maxX: 40, maxZ: 40 };
  assert.throws(() => book.observeNetwork(flow), /Stale/);
  for (let t = 1; t <= 250; t++) {
    assert.equal(flow.step([], far).visible, 0);
    assert.throws(() => flow.idAt(0), RangeError);
    book.observeNetwork(flow);
    assert.equal(book.observeNetwork(flow), 0);
    if (t < 50) assert.equal(book.stock('to'), 0);
  }
  assert.equal(book.stock('to'), 2);
  assert.ok(book.arrival('a') < book.arrival('z'));
  const copy = new Delivery(plan, book.snapshot());
  assert.equal(copy.snapshot(), book.snapshot());
  assert.equal(copy.observeNetwork(flow), 0);
  const altered = JSON.parse(book.snapshot());
  altered.stock.length = 0;
  assert.throws(() => new Delivery(plan, JSON.stringify(altered)), /stock/);
  const onlySecond = { minX: 9, minZ: -1, maxX: 11, maxZ: 10 };
  const start = new NetworkFlow(road(), opts);
  start.observe(onlySecond);
  assert.deepEqual(
    start.agents.map((a) => a.key),
    ['a'],
  );
  start.observe();
  assert.deepEqual(
    start.agents.map((a) => a.key),
    ['z', 'a'],
  );
});
test('a stale, conflicting, missing or invalid carrier cannot partially credit a batch', () => {
  const book = new Delivery(plan);
  const flow = new NetworkFlow(road(), opts);
  const initial = book.snapshot();
  const partial = new NetworkFlow(road(), { ...opts, agents: agents.slice(1) });
  partial.step();
  assert.throws(() => book.observeNetwork(partial), /Missing/);
  assert.equal(book.snapshot(), initial);
  flow.step();
  book.observeNetwork(flow);
  const before = book.snapshot();
  flow.p[0] = 6;
  assert.throws(() => book.observeNetwork(flow), /Conflicting/);
  flow.step();
  flow.p[1] = 8.4;
  flow.p[0] = NaN;
  assert.throws(() => book.observeNetwork(flow), /Conflicting/);
  assert.equal(book.snapshot(), before);
  flow.tick = 0;
  assert.throws(() => book.observeNetwork(flow), /Stale/);
  assert.throws(
    () => new Delivery({ ...plan, orders: [plan.orders[0], plan.orders[0]] }),
    /Duplicate/,
  );
});

test('cross-renderer evidence rejects skipped geometry, camera changes and changed orders', () => {
  const base = {
    meshes: ['parcel', 'bus'],
    camera: [1.1, 2, 3],
    order: { carrier: 'bus', arrived: null },
  };
  sameState(base, { ...base, camera: [1.1 + 1e-14, 2, 3] });
  assert.throws(() => sameState(base, { ...base, meshes: ['parcel'] }));
  assert.throws(() => sameState(base, { ...base, camera: [2, 2, 3] }));
  assert.throws(() => sameState(base, { ...base, order: { carrier: 'bus', arrived: 1550 } }));
  const image = (x) => png(Buffer.alloc(640 * 400 * 4, x), 640, 400);
  assert.throws(() => comparePixels(image(1), image(2), 'AB'));
  assert.throws(() => comparePixels(image(1), image(3), 'CD'));
  assert.throws(() => comparePixels(image(1), image(64), 'AC'));
  assert.equal(comparePixels(image(1), image(2), 'CD').max, 1);
});
test('proof and timing share inputs, include the save, and omit only warmup and frozen exit frames', () => {
  const a = trial(false),
    b = trial(true);
  assert.deepEqual(a.events, b.events);
  assert.equal(a.frames, b.frames);
  assert.equal(a.stepsPerFrame, 1);
  assert.equal(a.levelTicks, undefined);
  assert.equal(a.sampleFrames, undefined);
  const frames = Array(ticks).fill(1);
  frames[99] = 100;
  frames[999] = 50;
  frames[1589] = 25;
  frames[1590] = 100;
  const s = summarize([{ cpuMs: frames, stepMs: frames, queueMs: frames }]);
  assert.equal(s.active.count, 1490);
  assert.equal(s.active.queueMs.max, 50);
  assert.equal(s.save.cpuMs.p50, 50);
  assert.equal(s.east.cpuMs.max, 25);
});
