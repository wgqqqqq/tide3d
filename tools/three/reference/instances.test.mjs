import { test } from 'node:test';
import assert from 'node:assert/strict';
import { InstanceRuns } from '../../../packages/three/instances.js';

function mesh(id, tag = id) {
  return {
    id,
    isObject3D: true,
    material: { color: { r: 1, g: 0, b: 0 } },
    matrixWorld: { __tideMatrixStorage: { __tideMatrixStamp: tag } },
  };
}

test('instance runs coalesce groups, tints, shifts and removals without reading Matrix4 arrays', () => {
  const runs = new InstanceRuns();
  const a = { id: 11, slot: 3, objects: [mesh(1), mesh(2)] };
  const b = { id: 17, slot: 1, objects: [mesh(3)], white: true };
  const got = [];
  const tree = {
    syncInstances(packet) {
      got.push([...packet]);
      return 64;
    },
  };
  const stats = {
    transferBytes: 0,
    transferCalls: 0,
    worldSkipped: 0,
    worldBytes: 0,
    worldInstances: 0,
    worldBatches: 0,
  };
  const frame = () => {
    runs.begin();
    for (const g of [a, b]) assert.equal(runs.queue(g, stats), true);
    return runs.flush(tree, {}, stats, assert.fail);
  };
  assert.equal(frame(), 64);
  assert.deepEqual(got[0], [11, 3, 2, 1, 1, 0, 0, 2, 1, 0, 0, 17, 1, 1, 3, 1, 1, 1]);
  assert.equal(frame(), 0);
  assert.equal(stats.worldSkipped, 2);
  a.objects[1].material.color.g = 0.25;
  frame();
  assert.deepEqual(got[1], [11, 3, 2, 1, 1, 0, 0, 2, 1, 0.25, 0]);
  a.objects.reverse();
  b.slot++;
  frame();
  assert.deepEqual(got[2], [11, 3, 2, 2, 1, 0.25, 0, 1, 1, 0, 0, 17, 2, 1, 3, 1, 1, 1]);
  a.objects.pop();
  frame();
  assert.deepEqual(got[3], [11, 3, 1, 2, 1, 0.25, 0]);
  assert.equal(stats.transferCalls, 4);
  assert.equal(stats.worldBytes, got.flat().length * 8);
  assert.equal(stats.worldInstances, 9);
  assert.equal(stats.worldBatches, 6);
});

test('abort, public matrix, missing slots and GPU errors invalidate only affected runs', () => {
  const runs = new InstanceRuns();
  const g = { id: 7, slot: 8, objects: [mesh(1), mesh(2)] };
  const stats = {
    transferBytes: 0,
    transferCalls: 0,
    worldBytes: 0,
    worldBatches: 0,
    worldInstances: 0,
  };
  runs.begin();
  assert.ok(runs.queue(g, stats));
  runs.begin();
  assert.ok(runs.queue(g, stats));
  const failed = {
    syncInstances() {
      throw Error('submit');
    },
  };
  assert.throws(() => runs.flush(failed, {}, stats, assert.fail), /submit/);
  runs.begin();
  assert.ok(runs.queue(g, stats));
  const miss = { syncInstances: () => null };
  let called = 0;
  assert.equal(
    runs.flush(miss, {}, stats, (_host, b, slot) => {
      assert.equal(b, g);
      assert.equal(slot, 8);
      b.state = slot;
      called++;
      return 107;
    }),
    107,
  );
  assert.equal(called, 1);
  g.objects[1].matrixWorld.__tideMatrixStorage = null;
  runs.begin();
  assert.equal(runs.queue(g, stats), false);
  assert.equal(g.state, 8);
  assert.equal(runs.flush(failed, {}, stats, assert.fail), 0);
  assert.equal(runs.queue({ objects: [{ isInstancedMesh: true }] }, stats), false);
});
