import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { initSync, Simulation } from '../../target/tide3d-three/backend.js';
import { RoadNetwork } from './network.js';
import { GpuNetworkFlow, packLanes } from './gpu-network.js';
import { instanceSource } from './instance-binding.js';
import * as reference from '../../tools/three/reference/city/network.js';

initSync({
  module: await readFile(new URL('../../target/tide3d-three/backend_bg.wasm', import.meta.url)),
});
globalThis.__tideHost = { createSimulation: () => new Simulation() };

const agents = [
  { from: 0, to: 1, goal: 2, speed: 12, progress: 6 },
  { from: 0, to: 1, goal: 2, speed: 8, progress: 10 },
];
const regions = [
  { x: 0, z: 0 },
  { x: 80, z: 0, speedScale: 0.75 },
];
const local = { minX: -30, minZ: -10, maxX: 30, maxZ: 10 };

test('batched Rust lane plans match independent JS paths, including blocked routes', () => {
  for (const road of [
    RoadNetwork.grid(3, 3),
    new RoadNetwork({
      nodes: [
        { x: 0, z: 0 },
        { x: 20, z: 0 },
        { x: 0, z: 40 },
        { x: 20, z: 50 },
      ],
      edges: [
        [0, 1],
        [1, 2],
        [2, 0],
        [2, 3],
      ],
    }),
  ]) {
    const js = new reference.RoadNetwork(road);
    const n = road.nodes.length;
    for (let closed = -1; closed < road.edges.length; closed++) {
      const lanes = road.nextLanes(closed);
      assert(lanes instanceof Uint32Array);
      for (let a = 0; a < n; a++)
        for (let b = 0; b < n; b++) {
          const lane = lanes[a * n + b];
          const via = js.path(a, b, closed)[1];
          if (via === undefined) assert.equal(lane, 0xffffffff);
          else {
            const edge = road.edges[lane >> 1];
            assert.equal(edge[lane & 1], a);
            assert.equal(edge[1 - (lane & 1)], via);
          }
        }
    }
    road.dispose();
  }
});

test('seeds encode FIFO links in local slot order and preserve integer cruise distances', () => {
  const road = RoadNetwork.grid(3, 1);
  const { state, data, controls, open } = packLanes(road, { agents, regions });
  assert.deepEqual(Array.from(data.slice(0, 5)), [2, 2, 3, 4, 240000]);
  assert.deepEqual(Array.from(state.slice(0, 8)), [0, 0, 2, 360000, 0, 0, 12000, 2]);
  assert.equal(state[15], 1 << 8);
  assert.equal(state[23], 2);
  assert.equal(state[31], 1 << 8);
  assert.equal(state[22], 9000);
  assert.equal(controls[0], 0xffffffff);
  assert.deepEqual(controls.slice(4, 13), open);
  assert.deepEqual(controls.slice(13, 22), open);
  for (const patch of [
    { agents: [] },
    { agents: Array(129).fill(agents[0]) },
    { agents: [agents[0], agents[0]] },
    { agents: [{ ...agents[0], speed: 0.0001 }] },
    { agents: [{ ...agents[0], to: 2 }] },
    { gap: 0.000001 },
    { regions: [{ x: 1, z: 0, speedScale: 50 }] },
  ])
    assert.throws(() => packLanes(road, { agents, ...patch }), RangeError);
  road.dispose();
});

test('flow sends closure updates only on change and never labels late observations as current', async () => {
  const road = RoadNetwork.grid(3, 1);
  const flow = new GpuNetworkFlow(road, { agents, regions });
  assert.throws(() => flow.step(1), /Bind/);
  assert.equal(flow.observe(local).visible, 2);
  const mesh = {
    isInstancedMesh: true,
    instanceMatrix: { count: 4, array: new Float32Array(64), version: 0 },
    material: {},
    frustumCulled: true,
  };
  flow.bind(mesh);
  assert.equal(mesh.count, 2);
  const calls = [],
    changes = [];
  const report = new Uint32Array([1, 1, 2, 3, 4, 0, 0, 2, 2, 0, 0, 6, 0, 0, 0, 0]);
  const host = {
    create_kernel(shader, groups, state, data, control, words) {
      assert.equal(groups, 2);
      assert.equal(words, 16);
      assert.equal(control[0], 0xffffffff);
      return {
        controls: (packet) => changes.push(packet),
        submit(id, slot, count, steps) {
          calls.push([steps, count]);
          return 0;
        },
        read: () => report,
        free() {},
      };
    },
  };
  const batch = { id: 3 };
  const counters = { boundBatches: 0, boundInstances: 0, transferCalls: 0, transferBytes: 0 };
  const identity = Array.from({ length: 16 }, (_, i) => +(i % 5 === 0));
  const render = () => mesh[instanceSource].world.submit(host, batch, 0, counters, identity);
  render();
  assert.throws(() => flow.observe({ ...local, maxX: 12 }), /whole/);
  assert.throws(() => flow.step(123), /edge/);
  assert.throws(() => flow.advance(121));
  assert.equal(flow.stats.tick, 0);
  assert.equal(flow.advance(8, 1, local).visible, 2);
  assert.throws(() => flow.step(), /pending/);
  assert.equal(flow.step(1, local).observedTick, 0);
  assert.throws(() => flow.inspect(), /Render/);
  render();
  assert.equal(flow.observe().visible, 4);
  render();
  assert.deepEqual(calls, [
    [0, 2],
    [9, 2],
    [0, 4],
  ]);
  assert.equal(changes.length, 1);
  assert.deepEqual(changes[0].slice(4, 13), road.nextLanes(1));
  assert.deepEqual(changes[0].slice(13, 22), road.nextLanes());
  const pending = flow.inspectAsync();
  flow.step();
  render();
  const old = await pending;
  assert.equal(old.tick, 9);
  assert.equal(old.observedTick, 9);
  assert.equal(flow.stats.tick, 10);
  assert.equal(flow.stats.observedTick, 9);
  assert.equal(flow.stats.delivered, 9);
  assert.equal(flow.stats.moving, 3);
  assert.equal(changes.length, 2);
  assert.throws(() => flow.inspect(), /sync/);
  report[7] = 0;
  assert.equal(flow.inspect().summaryBytes, 64);
  assert.equal(flow.stats.observedTick, 10);
  flow.dispose();
  assert.equal(mesh.count, 0);
  assert.throws(() => flow.step(), /disposed/);
  road.dispose();
});

test('fixed JS control preserves headway and runs all regions behind a local view', () => {
  const flow = new reference.GpuNetworkFlow(reference.RoadNetwork.grid(3, 1), { agents, regions });
  const mesh = {
    instanceMatrix: {
      count: 4,
      array: new Float32Array(64),
      clearUpdateRanges() {},
      addUpdateRange() {},
    },
  };
  flow.bind(mesh);
  assert.equal(flow.step(1, local).visible, 2);
  assert.equal(flow.p[0], 360000);
  assert.equal(flow.p[1], 608000);
  assert.equal(mesh.instanceMatrix.array[12], -14);
  assert.equal(flow.stats.stranded, 2);
  assert.equal(flow.stats.waiting, 2);
  for (let i = 0; i < 5; i++) flow.advance(120, 1, local);
  assert(flow.inspect().delivered > 0);
  assert.equal(flow.stats.violations, 0);
  assert.equal(flow.stats.stranded, 2);
  assert.equal(flow.step().visible, 4);
  assert.equal(flow.stats.stranded, 0);
  flow.dispose();
});

test('a non-leading projection changes slots without changing a pending closure or its report', async () => {
  const road = RoadNetwork.grid(3, 1);
  const regions = [
    { id: 'west', x: 0, z: 0 },
    { id: 'north', x: 0, z: 80 },
    { id: 'east', x: 80, z: 0 },
  ];
  const blank = { ...local, minX: 120, maxX: 180 };
  const east = { ...local, minX: 50, maxX: 110 };
  const both = { ...local, maxX: 110 };
  const closure = { region: 'east', edge: 1 };
  assert.throws(
    () => new GpuNetworkFlow(road, { agents, regions: [regions[0], regions[0]] }),
    /unique/,
  );
  const mesh = {
    isInstancedMesh: true,
    instanceMatrix: { count: 6, array: new Float32Array(96), version: 0 },
    material: {},
    frustumCulled: true,
  };
  const flow = new GpuNetworkFlow(road, { agents, regions, view: blank }).bind(mesh);
  const packets = [];
  let report = new Uint32Array(24);
  const host = {
    create_kernel(shader, groups, state, data, control) {
      packets.push(control.slice());
      return {
        controls: (v) => packets.push(v.slice()),
        submit: () => 0,
        read: () => report,
        free() {},
      };
    },
  };
  const batch = { id: 1 };
  const counters = { boundBatches: 0, boundInstances: 0, transferCalls: 0, transferBytes: 0 };
  const identity = Array.from({ length: 16 }, (_, i) => +(i % 5 === 0));
  const render = () => mesh[instanceSource].world.submit(host, batch, 0, counters, identity);
  assert.equal(mesh.count, 0);
  assert.throws(() => flow.step({ region: 'missing', edge: 1 }), /region/);
  assert.throws(() => flow.step(closure, { ...east, maxX: 80 }), /whole/);
  assert.equal(flow.stats.tick, 0);
  flow.step(closure, local);
  assert.equal(flow.submittedTick, 0);
  flow.observe(east);
  assert.equal(mesh.count, 2);
  assert.throws(() => flow.step(1), /pending/);
  render();
  assert.equal(flow.submittedTick, 1);
  const none = 0xffffffff;
  assert.deepEqual(Array.from(packets[0].slice(0, 3)), [1, 2, 22]);
  assert.deepEqual(Array.from(packets[0].slice(22)), [none, none, 0]);
  report[23] = 2;
  const prior = flow.inspectAsync();
  flow.step(closure, { ...east, minX: 48 });
  render();
  assert.equal(packets.length, 1);
  flow.step({ region: 'west', edge: 1 }, both);
  render();
  assert.deepEqual(Array.from(packets[1].slice(22)), [0, none, 2]);
  assert.deepEqual(packets[1].slice(13, 22), road.nextLanes());
  assert.throws(() => flow.inspect(), /sync/);
  report = new Uint32Array(24);
  report[7] = 2;
  assert.equal(flow.inspect().observedTick, 3);
  assert.equal((await prior).observedTick, 1);
  assert.equal(flow.stats.observedTick, 3);
  assert.equal(flow.observe(blank).visible, 0);
  assert.equal(flow.observe().visible, 6);
  assert.equal(flow.stats.tick, 3);
  flow.dispose();
  road.dispose();
});

test('GPU lane packets cannot silently discard persistent agent IDs', () => {
  const road = RoadNetwork.grid(3, 1);
  assert.throws(() => packLanes(road, { agents: [{ ...agents[0], id: 'rider' }] }), /NetworkFlow/);
  road.dispose();
});
