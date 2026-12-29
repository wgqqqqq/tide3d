// node tools/three/reference/city/kernel-check.mjs
// Run the shipping WGSL directly on WebGPU. No renderer, WebAssembly, SDK
// packet builder or JS fallback. Test readbacks are outside the timed trials.
import assert from 'node:assert/strict';
import { launch } from '../../../compare/browser.mjs';
import shader from '../../../../packages/engine/kernels/lanes.js';
import { GpuNetworkFlow, RoadNetwork } from './network.js';

const pair = (from, to, goal, progress = 16, speed = 120) => ({ from, to, goal, progress, speed });
const samples = [
  {
    name: 'equal age and intersection exclusion',
    road: RoadNetwork.grid(3, 1),
    agents: [pair(0, 1, 2), pair(2, 1, 0)],
    steps: [[0], [1], [3], [1], [1, 1], [0, 0], [4, 1], [120]],
    check(tick, ref) {
      if (tick === 1 || tick === 4) assert.deepEqual(Array.from(ref.age), [0, tick]);
      if (tick === 5) assert(ref.p[1] < 0);
      if (tick === 6) assert(ref.stranded > 0);
    },
  },
  {
    name: 'downstream blockage and older contender',
    road: RoadNetwork.grid(3, 1),
    agents: [pair(0, 1, 2, 12), pair(2, 1, 0), pair(1, 0, 0, 4)],
    steps: [[1], [1], [1], [15], [120]],
    check(tick, ref) {
      if (tick === 2) assert.deepEqual(Array.from(ref.age), [0, 2, 0]);
      if (tick === 3) assert(ref.p[1] < 0 && ref.age[0] === 1);
    },
  },
  {
    name: 'simultaneous lane exit and entry',
    road: RoadNetwork.grid(4, 1),
    agents: [pair(0, 1, 2), pair(1, 2, 3)],
    steps: [[1], [120], [119]],
    check(tick, ref) {
      if (tick === 1) assert(ref.p[0] < 0 && ref.p[1] < 0 && ref.ahead[0] === -1);
    },
  },
  {
    name: '128 queued agents and hidden region',
    road: RoadNetwork.grid(2, 1, 520),
    agents: Array.from({ length: 128 }, (_, i) => pair(0, 1, 1, 516 - i * 4, 240)),
    regions: [
      { x: 0, z: 0 },
      { x: 1024, z: -100, speedScale: 0.5 },
    ],
    steps: [[1], [120, -1, true], [0], [120, 0], [120], [120]],
    check(tick, ref) {
      if (tick === 1) assert.equal(ref.waiting, 254);
    },
  },
  {
    name: 'route changes and regional isolation',
    road: RoadNetwork.grid(9, 9),
    regions: [
      { x: 0, z: 0 },
      { x: 224, z: 0, speedScale: 0.93 },
      { x: 0, z: 224, speedScale: 1.1 },
    ],
    agents: [pair(39, 40, 41), pair(31, 40, 49), pair(40, 41, 41, 12)],
    steps: [[0], [1, 76], [1, 76], [4, 77], [0, 76], [119, 76, true], [120], [120, 76], [1]],
    check(tick, ref) {
      if (tick === 1) assert(ref.rerouted === 2 && ref.occupants === 1);
    },
  },
];

function prepare({ road, agents, regions = [{ x: 0, z: 0 }], steps, check }) {
  const ref = new GpuNetworkFlow(road, { agents, regions });
  const matrix = new Float32Array(ref.count * 16);
  ref.bind({
    instanceMatrix: {
      array: matrix,
      count: ref.count,
      clearUpdateRanges() {},
      addUpdateRange() {},
    },
  });
  // The independent reference indexes directed lanes by endpoint order.
  // The kernel indexes them in pairs, following the original edge order.
  const lane = (index) => {
    const link = ref.links[index];
    return 2 * link.edge + Number(road.edges[link.edge][0] !== link.from);
  };
  const routes = (closed) =>
    Array.from(road.plan(closed), (to, key) => {
      const from = Math.floor(key / ref.n);
      return to < 0 || to === from ? 0xffffffff : lane(ref.lookup[from * ref.n + to]);
    });
  function rows() {
    const local = (id) => (id < 0 ? 0 : 1 + (id % ref.width));
    const result = [];
    for (let i = 0; i < ref.count; i++)
      result.push(
        lane(ref.lane[i]),
        lane(ref.prev[i]),
        ref.goal[i],
        ref.p[i] >>> 0,
        ref.age[i],
        ref.trips[i],
        ref.speed[i] / 60,
        local(ref.ahead[i]) | (local(ref.behind[i]) << 8),
      );
    return result;
  }
  const bits = (v) => new Uint32Array(Float32Array.of(v).buffer)[0];
  const links = [];
  ref.links.forEach((e, i) => {
    links[lane(i)] = [e.from, e.to, e.length, bits(e.x), bits(e.z), bits(e.u), bits(e.v), 0];
  });
  const data = [
    ref.width,
    regions.length,
    ref.n,
    links.length,
    ref.gap,
    bits(ref.offset),
    0,
    0,
    ...links.flat(),
    ...routes(-1),
    ...regions.flatMap((r) => [bits(r.x), bits(r.z)]),
  ];
  for (let i = 0; i < ref.count; i++) data.push(ref.home[i], ref.away[i], ref.cruise[i] / 60);
  const initial = rows();
  let previous = -1;
  const expected = [];
  const frames = steps.map(([count, closed = -1, local = false]) => {
    const controls = [closed, 0, 0, 0, ...routes(closed), ...routes(previous)];
    if (count) previous = closed;
    const visible = local ? ref.width : ref.count;
    const summary = ref.advance(count, closed);
    check(ref.tick, ref);
    expected.push({ state: rows(), matrix: matrix.slice(0, 16 * visible), summary, previous });
    return { controls, config: [count, 3, visible, 0] };
  });
  return { input: { data, initial, frames, count: ref.count, groups: regions.length }, expected };
}

// Runs inside a fresh browser context. Initialize the state only once per
// fixture, and clear the output to detect missing writes or hidden writes.
async function dispatch({ code, cases }) {
  const adapter = await navigator.gpu.requestAdapter();
  const device = await adapter.requestDevice();
  device.pushErrorScope('validation');
  const pipeline = await device.createComputePipelineAsync({
    layout: 'auto',
    compute: {
      module: device.createShaderModule({ code }),
      entryPoint: 'main',
    },
  });
  const results = [];
  for (const { data, initial, frames, count, groups } of cases) {
    const make = (size, usage) => device.createBuffer({ size, usage });
    const { STORAGE, COPY_DST, COPY_SRC, UNIFORM, MAP_READ } = GPUBufferUsage;
    const buffers = [
      initial.length,
      data.length,
      frames[0].controls.length,
      17 * count,
      8 * groups,
      4,
    ].map((words, i) => make(4 * words, COPY_DST | (i === 5 ? UNIFORM : STORAGE | COPY_SRC)));
    const write = (i, src) => device.queue.writeBuffer(buffers[i], 0, Uint32Array.from(src));
    write(0, initial);
    write(1, data);
    const group = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: buffers.map((buffer, binding) => ({ binding, resource: { buffer } })),
    });
    const snapshots = [];
    for (const { config, controls } of frames) {
      write(2, controls);
      write(5, config);
      const encoder = device.createCommandEncoder();
      encoder.clearBuffer(buffers[3]);
      const pass = encoder.beginComputePass();
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, group);
      pass.dispatchWorkgroups(groups);
      pass.end();
      const copies = [0, 3, 4].map((i) => {
        const source = buffers[i];
        const copy = make(source.size, MAP_READ | COPY_DST);
        encoder.copyBufferToBuffer(source, 0, copy, 0, source.size);
        return copy;
      });
      device.queue.submit([encoder.finish()]);
      snapshots.push(
        await Promise.all(
          copies.map(async (b) => {
            await b.mapAsync(GPUMapMode.READ);
            const out = [...new Uint32Array(b.getMappedRange())];
            b.destroy();
            return out;
          }),
        ),
      );
    }
    results.push(snapshots);
    for (const b of buffers) b.destroy();
  }
  const error = await device.popErrorScope();
  device.destroy();
  if (error) throw Error(error.message);
  return results;
}

const fixtures = samples.map(prepare);
const browser = await launch();
try {
  const page = await browser.newPage();
  await page.route('http://localhost/', (r) =>
    r.fulfill({ contentType: 'text/html', body: '<!DOCTYPE html>' }),
  );
  await page.goto('http://localhost/');
  const results = await page.evaluate(dispatch, {
    code: shader,
    cases: fixtures.map((x) => x.input),
  });
  const fields = [
    'moving',
    'waiting',
    'stranded',
    'delivered',
    'rerouted',
    'occupants',
    'violations',
  ];
  for (const [i, { input, expected }] of fixtures.entries()) {
    const name = samples[i].name;
    for (const [j, { state, matrix, summary, previous }] of expected.entries()) {
      const where = name + ' tick ' + summary.tick;
      const [actual, output, report] = results[i][j];
      assert.deepEqual(actual, state, where + ' per-agent state');
      for (const [k, field] of fields.entries()) {
        let sum = 0;
        for (let g = 0; g < input.groups; g++) sum += report[8 * g + k];
        assert.equal(sum, summary[field], where + ' ' + field);
      }
      for (let g = 0; g < input.groups; g++)
        assert.equal(report[8 * g + 7], g === 0 ? previous + 1 : 0, where + ' closure');
      const floats = new Float32Array(Uint32Array.from(output).buffer);
      const visible = matrix.length / 16;
      for (let k = 0; k < visible; k++) {
        assert.equal(output[k * 17 + 16], 0x03ffffff, where + ' material');
        for (let m = 0; m < 16; m++)
          assert(
            Math.abs(matrix[k * 16 + m] - floats[k * 17 + m]) < 0.0001,
            where + ' transform ' + k + '/' + m,
          );
      }
      assert(
        output.slice(visible * 17).every((x) => x === 0),
        where + ' hidden instances',
      );
    }
    console.log(name, expected.length, 'checkpoints,', expected.at(-1).summary.tick, 'ticks');
  }
} finally {
  await browser.close();
}
