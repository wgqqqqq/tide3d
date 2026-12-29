// node tools/three/reference/city/regions-parity.mjs after node tools/three/build.mjs.
// This checks the simulation and the diagnostic matrix path, not frame time.
// Both sides use the same grid, starts and island layout as Pocket City.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { initSync, Simulation } from '../../../../target/tide3d-three/backend.js';
import * as sdk from '../../../../packages/engine/network.js';
import * as js from './network.js';

initSync({
  module: await readFile(
    new URL('../../../../target/tide3d-three/backend_bg.wasm', import.meta.url),
  ),
});
globalThis.__tideHost = { createSimulation: () => new Simulation() };

const road = sdk.RoadNetwork.grid(9, 9);
const control = js.RoadNetwork.grid(9, 9);
assert.deepEqual(road.nodes, control.nodes);
assert.deepEqual(road.edges, control.edges);
const bridge = road.edges.findIndex(([a, b]) => a === 40 && b === 41);
assert.ok(bridge >= 0);
const agents = Array.from({ length: 100 }, (_, i) => {
  const [from, to] = road.edges[(i * 23) % road.edges.length];
  return {
    from,
    to,
    progress: 4 + (i % 13),
    speed: 7 + (i % 5),
    goal: (from + 2 + 9 * (i % 3)) % road.nodes.length,
  };
});
function islands(count) {
  const columns = Math.ceil(Math.sqrt(count)),
    center = Math.floor(columns / 2);
  const regions = [{ x: 0, z: 0, speedScale: 1 }];
  for (let i = 0; regions.length < count; i++) {
    const x = (i % columns) - center,
      z = Math.floor(i / columns) - center;
    if (x || z)
      regions.push({
        x: x * 224,
        z: z * 224,
        speedScale: (86 + ((regions.length * 17) % 28)) / 100,
      });
  }
  return regions;
}
function mesh(count) {
  return {
    isInstancedMesh: true,
    instanceMatrix: {
      count,
      array: new Float32Array(count * 16),
      clearUpdateRanges() {},
      addUpdateRange() {},
    },
  };
}
const fields = [
  'tick',
  'moving',
  'delivered',
  'waiting',
  'stranded',
  'rerouted',
  'occupants',
  'violations',
  'visible',
];
function summary(flow) {
  return Object.fromEntries(fields.map((key) => [key, flow.stats[key]]));
}
function run(count) {
  const regions = islands(count / agents.length);
  const wasm = new sdk.NetworkFlow(road, { agents, regions });
  const reference = new js.NetworkFlow(control, { agents, regions });
  const draw = mesh(count),
    expected = mesh(count);
  let maxPoseError = 0,
    maxMatrixError = 0,
    compared = 0,
    minMoving = count;
  const checkpoints = [];
  const local = { minX: -110, minZ: -110, maxX: 110, maxZ: 110 };
  function compare() {
    const { tick, visible } = wasm.stats;
    assert.deepEqual(summary(wasm), summary(reference));
    assert.equal(draw.count, visible);
    assert.equal(wasm.stats.summaryBytes, 9 * 8);
    assert.equal(wasm.stats.poseBytes, 0);
    // Explicitly opt into copies only while inspecting a snapshot. Rendering
    // shouldn't require reading .agents or calling .sync().
    wasm.unbind();
    assert.equal(wasm.sync(draw), reference.sync(expected));
    assert.equal(draw.count, visible);
    for (let i = 0; i < visible * 16; i++) {
      const delta = Math.abs(draw.instanceMatrix.array[i] - expected.instanceMatrix.array[i]);
      if (!(delta < 1e-6)) assert.fail(JSON.stringify({ count, tick, matrixIndex: i, delta }));
      maxMatrixError = Math.max(maxMatrixError, delta);
    }
    const poses = wasm.agents;
    assert.equal(poses.length, visible);
    for (let i = 0; i < visible; i++) {
      const id = reference.ids[i];
      const origin = regions[Math.floor(id / agents.length)];
      const link = reference.links[reference.lane[id]];
      const point = { link, prev: reference.links[reference.prev[id]], p: reference.p[id] };
      reference.project(point, reference.gap, reference.offset);
      const want = {
        id,
        x: point.x + origin.x,
        z: point.z + origin.z,
        yaw: Math.atan2(-point.dx || 0, -point.dz || 0),
        speed: reference.speed[id],
        from: link.from,
        to: link.to,
        goal: reference.goal[id],
        progress: point.p,
        trips: reference.trips[id],
      };
      const actual = poses[i];
      for (const key in want) {
        const delta = Math.abs(actual[key] - want[key]);
        if (!(delta < 1e-8)) assert.fail(JSON.stringify({ count, tick, i, key, actual, want }));
        maxPoseError = Math.max(maxPoseError, delta);
      }
    }
    assert.equal(wasm.stats.poseBytes, 56 + visible * (88 + 64));
    compared += visible;
    wasm.bind(draw);
  }
  try {
    wasm.bind(draw);
    compare();
    for (let t = 0; t < 480; t++) {
      const edge = t >= 120 && t < 360 ? bridge : -1;
      const window = t >= 240 && t < 360 ? local : undefined;
      wasm.step(edge, window);
      reference.step(edge, window);
      assert.deepEqual(summary(wasm), summary(reference));
      assert.equal(wasm.stats.visible, window ? 100 : count);
      assert.equal(wasm.stats.poseBytes, 0);
      assert.equal(wasm.stats.summaryBytes, 72);
      assert.equal(draw.count, wasm.stats.visible);
      minMoving = Math.min(minMoving, wasm.stats.moving);
      if (wasm.stats.tick % 120 === 0) {
        checkpoints.push(summary(wasm));
        compare();
      }
    }
    assert.ok(minMoving > count / 2 && wasm.stats.delivered > 0 && wasm.stats.rerouted > 0);
    assert.equal(wasm.stats.stranded + wasm.stats.violations, 0);
    // A non-central, partially clipped island exercises non-contiguous IDs
    // and confirms that changing the viewport does not advance the clock.
    const { x, z } = regions.at(-1);
    const last = { minX: x - 63, maxX: x + 63, minZ: z - 63, maxZ: z + 63 };
    wasm.observe(last);
    reference.observe(last);
    assert.ok(wasm.stats.visible > 0 && wasm.stats.visible < 100);
    assert.equal(wasm.stats.tick, 480);
    compare();
    return { count, checkpoints, minMoving, compared, maxPoseError, maxMatrixError };
  } finally {
    wasm.dispose();
    reference.dispose();
  }
}

try {
  console.log(
    JSON.stringify(
      { bridge, closeAfter: 120, zoomAfter: 240, openAfter: 360, rows: [10000, 100000].map(run) },
      null,
      2,
    ),
  );
} finally {
  road.dispose();
  control.dispose();
}
