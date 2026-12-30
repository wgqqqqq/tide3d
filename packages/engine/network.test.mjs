import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { initSync, Simulation } from '../../target/tide3d-three/backend.js';
import {
  BoxGeometry,
  InstancedMesh,
  MeshBasicMaterial,
  Object3D,
} from '../../target/tide3d-three/index.js';
import { RoadNetwork, NetworkFlow } from './network.js';

initSync({
  module: await readFile(new URL('../../target/tide3d-three/backend_bg.wasm', import.meta.url)),
});
globalThis.__tideHost = { createSimulation: () => new Simulation() };
const mesh = (n) => new InstancedMesh(new BoxGeometry(), new MeshBasicMaterial(), n);

test('routes follow undirected edges and remain independent of caller data', () => {
  const grid = RoadNetwork.grid(2, 2);
  assert.deepEqual(grid.nodes[0], { x: -10, z: -10 });
  assert.deepEqual(grid.path(0, 3), [0, 1, 3]);
  assert.deepEqual(grid.path(3, 0, 0), [3, 2, 0]);
  assert.deepEqual(grid.path(1, 1), [1]);
  const nodes = [
    { x: 0, z: 0 },
    { x: 60, z: 80 },
    { x: 80, z: 0 },
  ];
  const edges = [[0, 1]];
  const road = new RoadNetwork({ nodes, edges });
  nodes[0].x = Infinity;
  edges[0][1] = 2;
  assert.equal(road.nodes[0].x, 0);
  assert.deepEqual(road.path(0, 1), [0, 1]);
  assert.deepEqual(road.path(1, 0, 0), []);
  assert.deepEqual(road.path(0, 2), []);
  assert.throws(() => grid.path(-1, 0), /endpoint/);
  assert.throws(() => grid.path(1, 0, 4), /closed edge/);
  assert.throws(() => RoadNetwork.grid(129, 64));
  assert.throws(
    () =>
      new RoadNetwork({
        nodes: grid.nodes,
        edges: [
          [0, 1],
          [1, 0],
        ],
      }),
    /Duplicate/,
  );
  grid.dispose();
  road.dispose();
});

test('preview routes reuse the open and most recent closure until explicitly released', () => {
  const graph = RoadNetwork.grid(2, 2);
  const flow = new NetworkFlow(graph, { agents: [{ from: 0, to: 1, speed: 8, goal: 3 }] });
  const original = globalThis.__tideHost;
  const prepared = [];
  let created = 0,
    freed = 0;
  globalThis.__tideHost = {
    createSimulation() {
      const simulation = new Simulation();
      return {
        free: () => simulation.free(),
        createNetwork(...args) {
          created++;
          const planner = simulation.createNetwork(...args);
          return {
            prepareRoute(edge) {
              prepared.push(edge);
              planner.prepareRoute(edge);
            },
            route: planner.route.bind(planner),
            free() {
              freed++;
              planner.free();
            },
          };
        },
      };
    },
  };
  try {
    assert.throws(() => graph.path(4, 1));
    assert.equal(created, 0);
    assert.deepEqual(graph.path(0, 3, 0), [0, 2, 3]);
    const preview = graph.path(0, 3);
    preview[0] = 20;
    assert.deepEqual(graph.path(0, 3), [0, 1, 3]);
    assert.deepEqual(graph.path(3, 0, 0), [3, 2, 0]);
    assert.deepEqual(prepared, [0]);
    assert.deepEqual(graph.path(0, 3, 1), [0, 1, 3]);
    assert.deepEqual(prepared, [0, 1]);
    assert.equal(created, 1);
    graph.dispose();
    graph.dispose();
    assert.equal(freed, 1);
    assert.deepEqual(graph.path(0, 3, 1), [0, 1, 3]);
    assert.equal(created, 2);
    assert.deepEqual(prepared, [0, 1, 1]);
    assert.equal(flow.stats.tick, 0);
    assert.equal(flow.step().tick, 1);
  } finally {
    globalThis.__tideHost = original;
    graph.dispose();
    flow.dispose();
  }
  assert.equal(freed, 2);
});

test('hidden traffic waits for a blocked return route, then turns and resumes', () => {
  const road = RoadNetwork.grid(2, 1);
  const initial = { minX: 0, maxX: 0, minZ: 1.35, maxZ: 1.35 };
  const f = new NetworkFlow(road, { agents: [{ from: 0, to: 1, speed: 12 }], view: initial });
  const before = f.agents;
  assert.equal(before[0].progress, 10);
  assert.equal(before[0].yaw, -Math.PI / 2);
  const bus = mesh(1);
  const outside = { minX: 99, maxX: 100, minZ: -1, maxZ: 1 };
  for (let i = 0; i < 60; i++) assert.equal(f.step(0, outside).visible, 0);
  assert.equal(f.sync(bus), 0);
  assert.equal(bus.count, 0);
  assert.equal(f.observe().tick, 60);
  assert.equal(f.stats.stranded, 1);
  assert.equal(f.stats.waiting, 1);
  assert.equal(f.stats.occupants, 1);
  assert.equal(f.agents[0].progress, 16);
  const obj = new Object3D();
  for (let i = 0; i < 60; i++) {
    f.step();
    assert.equal(f.sync(bus), 1);
    const a = f.agents[0];
    obj.position.set(a.x, 0, a.z);
    obj.rotation.y = a.yaw;
    obj.updateMatrix();
    for (const [j, v] of obj.matrix.elements.entries())
      assert.ok(Math.abs(v - bus.instanceMatrix.array[j]) < 1e-5);
  }
  assert.equal(before[0].progress, 10);
  assert.equal(f.stats.delivered, 1);
  assert.equal(f.stats.violations, 0);
  assert.equal(f.agents[0].yaw, Math.PI / 2);
  f.dispose();
  f.dispose();
  assert.throws(() => f.step(), /disposed/);
  assert.throws(() => f.sync(bus), /disposed/);
});

test('an intersection admits one contender, and closure changes the next hop', () => {
  const road = RoadNetwork.grid(2, 2);
  const agents = [0, 3].map((from) => ({ from, to: 1, speed: 6, progress: 16 }));
  const f = new NetworkFlow(road, { agents });
  assert.equal(f.step(0).rerouted, 1);
  assert.equal(f.stats.waiting, 1);
  assert.equal(f.stats.delivered, 1);
  assert.equal(f.agents[0].from, 1);
  assert.equal(f.agents[0].to, 3);
  assert.equal(f.agents[1].speed, 0);
  assert.equal(f.stats.occupants, 0);
  f.dispose();
});

test('invalid inputs do not advance the flow', () => {
  const road = RoadNetwork.grid(2, 2);
  const a = { from: 0, to: 1, speed: 8 };
  for (const agents of [
    [a, a],
    [{ ...a, progress: 0 }],
    [{ ...a, to: 3 }],
    [{ ...a, speed: NaN }],
    [{ ...a, goal: 0 }],
  ])
    assert.throws(() => new NetworkFlow(road, { agents }));
  const f = new NetworkFlow(road, { agents: [a, { ...a, from: 1, to: 0 }] });
  assert.throws(() => f.step(0, { minX: 5, maxX: 1, minZ: 0, maxZ: 9 }), /view/);
  assert.throws(() => f.step(0.2), /closed edge/);
  assert.throws(() => f.sync(mesh(1)), /large enough/);
  assert.equal(f.stats.tick, 0);
  f.dispose();
});

test('batched steps return one window and one pose set for multiple meshes', () => {
  const road = RoadNetwork.grid(2, 2);
  const agents = [
    { from: 0, to: 1, speed: 8, goal: 3 },
    { from: 2, to: 3, speed: 10 },
  ];
  const stepped = new NetworkFlow(road, { agents });
  const batch = new NetworkFlow(road, { agents });
  const body = mesh(2),
    lights = mesh(2);
  for (const count of [0, 2.4, 121, NaN]) assert.throws(() => batch.advance(count));
  assert.equal(batch.stats.tick, 0);
  for (const [count, closed, view] of [
    [1, -1],
    [60, 2, { minX: -50, maxX: 50, minZ: -50, maxZ: 0 }],
    [120, -1],
  ]) {
    for (let i = 0; i < count; i++) stepped.step(closed, view);
    assert.deepEqual(batch.advance(count, closed, view), stepped.stats);
    assert.equal(batch.sync(body, lights), stepped.stats.visible);
    assert.deepEqual(body.instanceMatrix.array, lights.instanceMatrix.array);
    assert.throws(() => batch.idAt(body.count));
    assert.throws(() => batch.idAt(-1));
    for (const [index, agent] of stepped.agents.entries())
      assert.equal(batch.idAt(index), agent.id);
    assert.deepEqual(batch.agents, stepped.agents);
    // Editing one mesh cannot mutate other meshes or the next transfer.
    body.instanceMatrix.array.fill(0);
    batch.sync(body);
    assert.deepEqual(
      body.instanceMatrix.array.slice(0, 16 * body.count),
      lights.instanceMatrix.array.slice(0, 16 * body.count),
    );
  }
  assert.throws(() => batch.sync(body, mesh(1)));
  batch.dispose();
  stepped.dispose();
});

test('packed snapshots defer full precision readback and match the older SDK packet', () => {
  const graph = RoadNetwork.grid(2, 2);
  const options = {
    agents: [
      { from: 2, to: 3, speed: 7, goal: 1 },
      { from: 0, to: 1, speed: 9, goal: 3 },
      { from: 3, to: 2, speed: 8 },
    ],
  };
  const original = globalThis.__tideHost;
  let queries = 0,
    bytes;
  const flows = [];
  const make = (mode) => {
    globalThis.__tideHost = {
      createSimulation() {
        const host = new Simulation();
        return {
          free: () => host.free(),
          createNetwork(...args) {
            const world = host.createNetwork(...args);
            const packed = world.advancePacked?.bind(world);
            const observe = world.observe.bind(world);
            world.observe = (...x) => {
              if (mode === 'packed') queries++;
              return observe(...x);
            };
            world.advancePacked =
              mode !== 'packed'
                ? undefined
                : (...x) => {
                    const packet = packed(...x);
                    bytes = packet.byteLength;
                    return packet;
                  };
            if (mode === 'single') world.advance = undefined;
            return world;
          },
        };
      },
    };
    const f = new NetworkFlow(graph, options);
    flows.push(f);
    return f;
  };
  try {
    const packed = make('packed'),
      compat = make('legacy'),
      single = make('single');
    const a = mesh(3),
      b = mesh(3);
    for (const view of [
      undefined,
      { minX: -20, maxX: 20, minZ: -20, maxZ: 0 },
      { minX: 55, maxX: 60, minZ: 0, maxZ: 1 },
    ]) {
      const before = queries;
      for (const f of flows) f.advance(8, 1, view);
      const n = packed.stats.visible;
      assert.equal(bytes, 56 + 68 * n);
      assert.deepEqual(packed.stats, compat.stats);
      assert.deepEqual(packed.stats, single.stats);
      packed.sync(a);
      compat.sync(b);
      assert.deepEqual(a.instanceMatrix.array, b.instanceMatrix.array);
      for (let i = 0; i < n; i++) assert.equal(packed.idAt(i), compat.idAt(i));
      assert.equal(queries, before);
      if (view) view.minX = 999;
      assert.deepEqual(packed.agents, compat.agents);
      assert.deepEqual(packed.agents, single.agents);
      assert.equal(queries, before + 1);
    }
  } finally {
    globalThis.__tideHost = original;
    for (const f of flows) f.dispose();
  }
});

test('one connected network retains 1000 draws, with independent decision and draw windows', () => {
  const roads = RoadNetwork.grid(32, 32, 40);
  const agents = roads.edges.slice(0, 1000).map(([from, to], i) => ({
    id: 'unit-' + i,
    from,
    to,
    speed: 12,
  }));
  const far = { minX: 5000, minZ: 5000, maxX: 5010, maxZ: 5010 };
  const near = { minX: -100, minZ: -100, maxX: 100, maxZ: 100 };
  const body = mesh(1000),
    lights = mesh(1000),
    copy = mesh(1000);
  const initial = body.instanceMatrix.array.slice();
  const full = new NetworkFlow(roads, { agents });
  const original = globalThis.__tideHost;
  const packets = [];
  let flow;
  try {
    globalThis.__tideHost = {
      createSimulation() {
        const host = new Simulation();
        return {
          free: () => host.free(),
          createNetwork(...args) {
            const world = host.createNetwork(...args);
            for (const method of ['advancePacked', 'advanceBound', 'lookup', 'observe', 'transforms']) {
              const run = world[method].bind(world);
              world[method] = (...values) => {
                const packet = run(...values);
                packets.push([method, packet.byteLength]);
                return packet;
              };
            }
            return world;
          },
        };
      },
    };
    flow = new NetworkFlow(roads, { agents, view: far });
    globalThis.__tideHost = original;
    assert.throws(() => flow.bind(body, mesh(999)), /capacity/);
    assert.equal(body.count, 1000);
    assert.equal(body.frustumCulled, true);
    flow.bind(body, lights);
    assert.deepEqual([body.count, lights.count], [0, 0]);
    assert.deepEqual(packets.splice(0), [['advancePacked', 56], ['advanceBound', 72]]);
    for (const closed of [[8, 9], [9, 8], []]) {
      full.advance(8, closed);
      const stats = flow.advance(8, closed, near, null);
      assert.equal(flow.snapshot(), full.snapshot());
      assert.equal(stats.visible, 1000);
      assert.equal(body.count, lights.count);
      assert.equal(body.count, 1000);
      assert.ok(flow.cruising > 0 && flow.cruising < 1000);
      assert.equal(flow.keyAt(71), 'unit-71');
      assert.equal(stats.poseBytes, 0);
      assert.equal(stats.summaryBytes, 72);
      assert.deepEqual(packets.splice(0), [['advanceBound', 72]]);
    }
    assert.deepEqual(body.instanceMatrix.array, initial);
    assert.deepEqual(lights.instanceMatrix.array, initial);
    assert.throws(() => flow.sync(copy), /unbind/);
    assert.throws(() => flow.step(-1, near, { ...far, minX: NaN }), /view/);
    assert.equal(flow.stats.tick, 24);
    full.step(-1, near);
    const stats = flow.step(-1, far, near);
    assert.ok(stats.visible > 0 && stats.visible < 1000);
    assert.equal(body.count, full.stats.visible);
    assert.equal(lights.count, body.count);
    assert.equal(flow.keyAt(0), full.keyAt(0));
    assert.equal(flow.get('unit-0').x, full.get('unit-0').x);
    assert.equal(stats.poseBytes, 88);
    near.minX = 100;
    assert.deepEqual(flow.agents, full.agents);
    assert.equal(flow.agents, flow.agents);
    assert.deepEqual(packets.splice(0), [
      ['advanceBound', 72],
      ['lookup', 88],
      ['observe', 56 + 88 * body.count],
    ]);
    flow.unbind();
    assert.deepEqual([body.count, lights.count], [0, 0]);
    flow.sync(body, lights);
    full.sync(copy);
    assert.deepEqual(body.instanceMatrix.array, copy.instanceMatrix.array);
    assert.deepEqual(lights.instanceMatrix.array, copy.instanceMatrix.array);
    assert.deepEqual(packets.splice(0), [['transforms', 64 * body.count]]);
    assert.equal(flow.step(-1, far, null).visible, 1000);
    assert.equal(flow.sync(body), 1000);
    assert.equal(flow.stats.poseBytes, 64000);
    assert.equal(flow.step(-1, far).visible, 0);
    assert.equal(flow.stats.summaryBytes, undefined);
    flow.bind(body, lights).observe();
    assert.deepEqual([body.count, lights.count], [1000, 1000]);
    flow.dispose();
    assert.deepEqual([body.count, lights.count], [0, 0]);
  } finally {
    globalThis.__tideHost = original;
    flow?.dispose();
    full.dispose();
    roads.dispose();
  }
});

test('regional rendering transfers only a summary until the caller explicitly reads poses', () => {
  const road = RoadNetwork.grid(2, 2);
  const options = {
    agents: [{ from: 0, to: 1, speed: 12 }],
    regions: [
      { x: 0, z: 0 },
      { x: 100, z: 20, speedScale: 0.5 },
    ],
    parallel: false,
  };
  const flow = new NetworkFlow(road, options);
  const cars = mesh(2),
    oldMatrix = cars.instanceMatrix.array.slice();
  assert.equal(flow.workerCount, 1);
  assert.throws(() => flow.bind(mesh(1)), /capacity/);
  const colored = mesh(2);
  colored.setColorAt(0, { toArray() {} });
  assert.throws(() => flow.bind(colored), /colors/);
  assert.equal(flow.bind(cars), flow);
  assert.equal(cars.frustumCulled, false);
  assert.throws(() => flow.bind(mesh(2)), /already bound/);
  assert.throws(() => flow.sync(cars), /unbind/);
  const stats = flow.advance(2);
  assert.deepEqual(
    [stats.tick, stats.visible, stats.moving, stats.summaryBytes, stats.poseBytes],
    [2, 2, 2, 72, 0],
  );
  assert.deepEqual(cars.instanceMatrix.array, oldMatrix);
  const second = flow.observe({ minX: 90, minZ: 0, maxX: 110, maxZ: 20 });
  assert.equal(cars.count, 1);
  assert.equal(second.tick, 2);
  assert.equal(second.poseBytes, 0);
  assert.equal(flow.idAt(0), 1);
  assert.equal(flow.agents[0].x, 100.2);
  assert.equal(second.poseBytes, 8 * (7 + 11));
  flow.observe({ minX: 200, minZ: 0, maxX: 210, maxZ: 20 });
  assert.equal(cars.count, 0);
  flow.unbind();
  assert.equal(cars.frustumCulled, true);
  assert.equal(flow.sync(cars), 0);
  flow.observe();
  assert.equal(flow.sync(cars), 2);
  assert.equal(flow.stats.poseBytes, 128);
  assert.equal(cars.instanceMatrix.array[28], Math.fround(100.2));
  flow.bind(cars).dispose();
  assert.equal(cars.count, 0);
  assert.equal(cars.frustumCulled, true);
  flow.dispose();
  assert.throws(() => flow.bind(cars), /disposed/);
  assert.throws(() => new NetworkFlow(road, { ...options, regions: [] }), /regions/);
  assert.throws(
    () => new NetworkFlow(road, { ...options, regions: [{ x: 0, z: 0, speedScale: 0 }] }),
    /region/,
  );
  road.dispose();
});

test('named closures follow regions across reordered declarations and hidden windows', () => {
  const road = RoadNetwork.grid(3, 1);
  const agents = [{ from: 0, to: 1, goal: 2, speed: 12, progress: 14 }];
  const regions = [
    { id: 'west', x: 0, z: 0 },
    { id: 'east', x: 80, z: 0 },
  ];
  const a = new NetworkFlow(road, { agents, regions });
  const b = new NetworkFlow(road, { agents, regions: [...regions].reverse() });
  const legacy = new NetworkFlow(road, { agents, regions });
  const hidden = { minX: 160, minZ: -10, maxX: 220, maxZ: 10 };
  const east = { minX: 50, minZ: -10, maxX: 110, maxZ: 10 };
  // Mutating caller-owned options must not change established identities.
  regions[0].id = 'moved';
  for (const invalid of [{ region: 'moved', edge: 1 }, { region: 'east', edge: 3 }, { edge: 0 }])
    assert.throws(() => a.step(invalid), RangeError);
  assert.equal(a.stats.tick, 0);
  assert.throws(
    () => new NetworkFlow(road, { agents, regions: [regions[0], regions[0]] }),
    /unique/,
  );
  assert.throws(
    () => new NetworkFlow(road, { agents, regions: [{ x: 0, z: 0, id: ' ' }] }),
    /nonempty/,
  );
  const westClosure = { region: 'west', edge: 1 };
  assert.deepEqual(a.advance(30, westClosure, hidden), legacy.advance(30, 1, hidden));
  assert.deepEqual(b.advance(30, westClosure, hidden), a.stats);
  for (const flow of [a, b, legacy]) {
    assert.equal(flow.stats.visible, 0);
    assert.equal(flow.stats.stranded, 1);
    assert.equal(flow.observe(east).visible, 1);
    assert(flow.agents[0].x > 76);
  }
  for (const closure of [{ region: 'east', edge: 1 }, -1]) {
    assert.deepEqual(a.advance(20, closure), b.advance(20, closure));
    const pose = ({ id, ...value }) => value;
    assert.deepEqual(a.agents.map(pose), b.agents.map(pose).reverse());
  }
  assert.equal(a.stats.stranded, 0);
  for (const flow of [a, b, legacy]) flow.dispose();
  road.dispose();
});

test('persistent keys survive compacted slots, empty views and shuffled restarts', () => {
  const road = RoadNetwork.grid(3, 1);
  const agents = [
    { id: 'robot/甲', from: 0, to: 1, goal: 2, speed: 12 },
    { id: 'robot/乙', from: 2, to: 1, goal: 0, speed: 12 },
  ];
  const right = { minX: 0, minZ: -4, maxX: 20, maxZ: 4 };
  const empty = { minX: 100, minZ: 100, maxX: 101, maxZ: 101 };
  const net = new NetworkFlow(road, { agents });
  assert.equal(net.keyAt(0), 'robot/甲');
  net.observe(right);
  assert.equal(net.keyAt(0), 'robot/乙');
  assert.equal(net.get('robot/甲').x, -10);
  assert.equal(net.get('unknown'), undefined);
  assert.equal(net.stats.tick, 0);
  const visible = net.agents[0];
  assert.deepEqual(visible, net.get(visible.key));
  visible.x = 1000;
  assert.equal(net.get('robot/乙').x, 10);
  assert.equal(net.advance(42, -1, empty).visible, 0);
  assert.equal(net.get('robot/乙').progress < 0, true);
  assert.throws(() => net.keyAt(0), /slot/);
  const saved = net.snapshot();
  const next = new NetworkFlow(road, { agents: [...agents].reverse(), view: empty }, saved);
  assert.equal(next.get('robot/甲').id, 1);
  assert.equal(next.snapshot(), saved);
  agents[0].id = 'external-mutation';
  for (const edge of [1, 0, -1, 1, -1]) {
    net.advance(107, edge, empty);
    next.advance(107, edge);
    assert.equal(next.snapshot(), net.snapshot());
    assert.equal(next.get('robot/甲').x, net.get('robot/甲').x);
    assert.equal(next.keyAt(1), 'robot/甲');
  }
  net.dispose();
  assert.throws(() => net.get('robot/甲'), /disposed/);
  assert.throws(() => net.snapshot(), /disposed/);
  next.dispose();
  road.dispose();
});

test('persistent names reject malformed declarations and incompatible saves', () => {
  const road = RoadNetwork.grid(3, 1);
  const a = { id: 'a', from: 0, to: 1, goal: 2, speed: 10 };
  const b = { from: 2, to: 1, goal: 0, speed: 12 };
  for (const id of [undefined, 'a', '', 5, ' b', 'x'.repeat(257)]) {
    assert.throws(() => new NetworkFlow(road, { agents: [a, { ...b, id }] }));
  }
  assert.throws(() => new NetworkFlow(road, { agents: [a], regions: [{ x: 0, z: 0 }] }));
  const flow = new NetworkFlow(road, { agents: [a] });
  const save = flow.snapshot();
  flow.dispose();
  for (const state of [null, '', '{}', save.slice(0, 20)]) {
    assert.throws(() => new NetworkFlow(road, { agents: [a] }, state));
  }
  for (const options of [
    { id: 'reused' },
    { id: undefined },
    { speed: 11 },
    { from: 2, goal: 0 },
  ]) {
    assert.throws(() => new NetworkFlow(road, { agents: [{ ...a, ...options }] }, save));
  }
  const anonymous = new NetworkFlow(road, { agents: [b] });
  assert.throws(() => anonymous.keyAt(0), /IDs/);
  assert.throws(() => anonymous.snapshot(), /IDs/);
  anonymous.dispose();
  road.dispose();
});

test('one connected graph crosses three windows and restores a simultaneous cut while hidden', () => {
  const road = RoadNetwork.grid(5, 2);
  // Top row 0..4 and bottom row 5..9. Both horizontal links between
  // columns 1 and 2 must be closed before the east side is unreachable.
  const top = road.edges.findIndex(([a, b]) => a === 1 && b === 2);
  const bottom = road.edges.findIndex(([a, b]) => a === 6 && b === 7);
  const cuts = [bottom, top];
  assert.deepEqual(road.path(0, 4, cuts), []);
  assert.equal(road.nextLanes(cuts)[4], 0xffffffff);
  assert.deepEqual(road.path(4, 0, [top, bottom, top]), []);
  assert.deepEqual(road.path(0, 4, []), [0, 1, 2, 3, 4]);
  assert(road.path(0, 4, top).includes(6));
  assert.deepEqual(road.path(0, 1, [0, 1]), []);
  assert.deepEqual(road.path(0, 1, cuts), [0, 1]);
  assert.throws(() => road.nextLanes([top, 1e12]), /closed edge/);
  road.dispose();
  assert.deepEqual(road.path(0, 4, cuts), []);

  const agents = [
    { id: 'north', from: 0, to: 1, goal: 4, speed: 12 },
    { id: 'south', from: 9, to: 8, goal: 5, speed: 12 },
  ];
  const west = { minX: -50, maxX: -20, minZ: -15, maxZ: 15 };
  const centre = { minX: -10, maxX: 10, minZ: -15, maxZ: 15 };
  const east = { minX: 20, maxX: 50, minZ: -15, maxZ: 15 };
  const flow = new NetworkFlow(road, { agents, view: west });
  const id = flow.keyAt(0);
  assert.equal(id, 'north');
  assert.equal(flow.advance(120, cuts, centre).visible, 0);
  assert.deepEqual([flow.stats.stranded, flow.stats.waiting, flow.stats.violations], [2, 2, 0]);
  const state = flow.snapshot();
  for (const invalid of [[top, -1], [-2], [1.2], [NaN], [undefined], [road.edges.length]]) {
    assert.throws(() => flow.step(invalid), /closed edge/);
    assert.equal(flow.snapshot(), state);
  }
  const reversed = [...agents].reverse();
  const restored = new NetworkFlow(road, { agents: reversed, view: centre }, state);
  assert.equal(restored.snapshot(), state);
  const stopped = restored.get(id).x;
  flow.step(cuts);
  restored.step([top, bottom, top], east);
  assert.equal(restored.get(id).x, stopped);
  assert.equal(flow.snapshot(), restored.snapshot());
  cuts.length = 0;
  flow.advance(120, cuts, centre);
  restored.advance(120, -1, west);
  assert(flow.agents.some((a) => a.key === id));
  assert.equal(restored.stats.visible, 0);
  assert.equal(restored.get(id).x, flow.get(id).x);
  for (let i = 0; i < 2; i++) {
    flow.advance(120, [], east);
    restored.advance(120);
  }
  assert.equal(flow.keyAt(0), id);
  assert.equal(flow.get(id).trips, 1);
  assert.equal(flow.stats.violations, 0);
  assert.equal(restored.snapshot(), flow.snapshot());
  flow.dispose();
  restored.dispose();

  const regional = new NetworkFlow(road, {
    agents: [{ from: 0, to: 1, goal: 4, speed: 12 }],
    regions: [{ x: 0, z: 0 }],
  });
  assert.throws(() => regional.step([top, bottom]), /single network/);
  assert.equal(regional.stats.tick, 0);
  regional.dispose();
  road.dispose();
});

test('stage a closure packet only when its contents change, including in-place edits', () => {
  const original = globalThis.__tideHost;
  const staged = [];
  globalThis.__tideHost = {
    createSimulation() {
      const simulation = new Simulation();
      return {
        free: () => simulation.free(),
        createNetwork(...args) {
          const world = simulation.createNetwork(...args);
          return {
            advancePacked: world.advancePacked.bind(world),
            stageClosures(edges) {
              staged.push([...edges]);
              world.stageClosures(edges);
            },
            free: world.free.bind(world),
          };
        },
      };
    },
  };
  const road = RoadNetwork.grid(2, 2);
  let flow;
  try {
    flow = new NetworkFlow(road, { agents: [{ from: 0, to: 1, goal: 3, speed: 12 }] });
    const cuts = [2, 3];
    assert.equal(flow.step(cuts).stranded, 1);
    assert.equal(flow.step([3, 2, 3]).stranded, 1);
    assert.equal(flow.observe().stranded, 1);
    assert.equal(flow.step([]).stranded, 0);
    assert.equal(flow.step(cuts).stranded, 1);
    assert.deepEqual(staged, [[2, 3]]);
    cuts[0] = 0;
    assert.equal(flow.step(cuts).stranded, 0);
    assert.deepEqual(staged, [
      [2, 3],
      [0, 3],
    ]);
  } finally {
    globalThis.__tideHost = original;
    flow?.dispose();
    road.dispose();
  }
});

test('sparse routing crosses a 1024-node graph, detours and rejects disconnected previews', () => {
  const roads = RoadNetwork.grid(32, 32);
  try {
    const cuts = roads.edges.flatMap(([a, b], i) => (a % 32 === 15 && b === a + 1 ? [i] : []));
    assert.equal(cuts.length, 32);
    assert.equal(roads.path(0, 31).length, 32);
    assert.equal(roads.path(0, 31, cuts.slice(0, -1)).length, 94);
    assert.deepEqual(roads.path(0, 31, cuts), []);
    assert.equal(roads.path(31, 0).length, 32);
    assert.throws(() => roads.nextLanes(), /path\(\)/);
  } finally {
    roads.dispose();
  }
});

test('bounded decisions preserve full state when changing views, closing, and restarting', () => {
  const roads = RoadNetwork.grid(1024, 1, 40);
  const away = { minX: 90000, minZ: -5, maxX: 90100, maxZ: 5 };
  const near = { minX: -100, minZ: -5, maxX: 100, maxZ: 5 };
  const agents = [
    { id: 'a', from: 510, to: 511, goal: 514, speed: 14, progress: 8 },
    { id: 'b', from: 510, to: 511, goal: 514, speed: 7, progress: 20 },
  ];
  const full = new NetworkFlow(roads, { agents });
  let tiered = new NetworkFlow(roads, { agents, view: away });
  try {
    full.step();
    tiered.step(-1, away);
    assert.equal(tiered.cruising, 2);
    assert.equal(full.cruising, 0);
    assert.equal(tiered.stats.visible, 0);
    assert.equal(tiered.observe(near).visible, 2);
    assert.deepEqual(tiered.agents, full.agents);
    for (let block = 0; block < 14; block++) {
      const closed = block < 4 ? 511 : -1;
      const view = block === 1 ? near : away;
      full.advance(120, closed);
      tiered.advance(120, closed, view);
      assert.ok(tiered.snapshot() === full.snapshot());
      if (block === 1) {
        assert.equal(tiered.cruising, 0);
        assert.equal(tiered.stats.stranded, 2);
        const saved = tiered.snapshot();
        tiered.dispose();
        tiered = new NetworkFlow(roads, { agents: [...agents].reverse(), view }, saved);
        assert.ok(tiered.snapshot() === saved);
      }
    }
    assert.ok(tiered.stats.delivered > 0);
    assert.equal(tiered.stats.violations, 0);
  } finally {
    tiered.dispose();
    full.dispose();
    roads.dispose();
  }
});
