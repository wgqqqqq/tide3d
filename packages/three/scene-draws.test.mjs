import test from 'node:test';
import assert from 'node:assert/strict';
import { WorldDraws } from './scene-draws.js';

const mesh = (id) => ({
  id,
  isObject3D: true,
  material: { color: { r: 1, g: 0, b: 1 } },
  matrixWorld: { __tideMatrixStorage: { __tideMatrixStamp: id + 1 } },
});

test('resident draw ABI sends membership and tint deltas, never changed matrices', () => {
  const runs = new WorldDraws();
  const packets = [];
  const tree = {
    executeWorld(n, rows) {
      packets.push([n, ...rows]);
      return [24, 1, 0, 2];
    },
  };
  const a = { objects: [mesh(8), mesh(9)], slot: 2, id: 71 };
  const b = { objects: [mesh(11)], slot: 3, id: 72 };
  const stats = {
    worldRetained: 0,
    worldRebuilds: 0,
    worldBytes: 0,
    transferCalls: 0,
    transferBytes: 0,
    worldPatchRows: 0,
    worldSkipped: 0,
    worldBatches: 0,
    worldInstances: 0,
  };
  const draw = (...batches) => {
    runs.begin(tree);
    for (const batch of batches) assert.ok(runs.queue(batch, stats));
    assert.equal(runs.flush(tree, null, stats, assert.fail), 24);
    runs.reset();
    return packets.at(-1);
  };
  assert.deepEqual(draw(a, b), [2, 0, 71, 2, 2, 8, 1, 0, 1, 9, 1, 0, 1, 1, 72, 3, 1, 11, 1, 0, 1]);
  a.objects[1].matrixWorld.__tideMatrixStorage.__tideMatrixStamp++;
  assert.deepEqual(draw(a, b), [2]);
  b.objects[0].material.color.r = 0.2;
  assert.deepEqual(draw(a, b), [2, 1, 72, 3, 1, 11, 0.2, 0, 1]);
  a.objects.reverse();
  assert.deepEqual(draw(a, b), [2, 0, 71, 2, 2, 9, 1, 0, 1, 8, 1, 0, 1]);
  a.slot++;
  assert.deepEqual(draw(a, b), [2, 0, 71, 3, -1]);
  assert.deepEqual(draw(b), [1, 0, 72, 3, 1, 11, 0.2, 0, 1]);
  b.state = null;
  assert.equal(draw(b).length, 9);
  assert.deepEqual(draw(), [0]);
  assert.equal(draw(b).length, 9);
  assert.equal(stats.worldRetained, 6);
});

test('failed submissions, exposed matrices and stale identities cannot take over a retained group', () => {
  const runs = new WorldDraws(),
    stats = {};
  const tree = {
    executeWorld() {
      throw Error('aborted');
    },
  };
  const b = { objects: [mesh(9)], slot: 0, id: 3 };
  runs.begin(tree);
  assert.ok(runs.queue(b, stats));
  assert.throws(() => runs.flush(tree, null, stats, assert.fail), /aborted/);
  runs.reset();
  tree.executeWorld = (n, rows) => {
    assert.equal(rows.length, 8);
    return null;
  };
  runs.begin(tree);
  assert.ok(runs.queue(b, stats));
  assert.equal(
    runs.flush(tree, null, stats, (_backend, batch) => {
      assert.equal(batch, b);
      return 68;
    }),
    68,
  );
  runs.reset();
  runs.begin(tree);
  b.objects[0].matrixWorld.__tideMatrixStorage = null;
  assert.equal(runs.queue(b, stats), false);
  runs.reset();
});

test('switching trees and aborted frames never borrow another layout', () => {
  const runs = new WorldDraws();
  const group = { objects: [mesh(23)], slot: 1, id: 4 };
  const packets = [];
  const a = {
    executeWorld(n, rows) {
      packets.push([n, rows.length]);
      return [0, 0, 0, 0];
    },
  };
  const b = { ...a };
  const draw = (tree) => {
    runs.begin(tree);
    runs.queue(group, {});
    runs.flush(tree, null, {}, assert.fail);
    runs.reset();
  };
  draw(a);
  draw(b);
  draw(a);
  draw(a);
  assert.deepEqual(packets, [
    [1, 8],
    [1, 8],
    [1, 8],
    [1, 0],
  ]);
  runs.begin(a);
  runs.queue(group, {});
  runs.reset(); // renderer throws before flushing
  runs.begin(a);
  runs.flush(a, null, {}, assert.fail);
  assert.deepEqual(packets.at(-1), [0, 0]);
  draw(a);
  assert.deepEqual(packets.at(-1), [1, 8]);
});

test('sparse tints and palette changes keep the layout until membership changes', () => {
  const runs = new WorldDraws();
  const batch = { id: 21, slot: 7, objects: Array.from({ length: 1024 }, (_, i) => mesh(i + 10)) };
  const tree = {
    executeWorld(count, rows) {
      assert.equal(count, 1);
      this.packet = [...rows];
      return [0, 0, 0, 0];
    },
  };
  const draw = () => {
    runs.begin(tree);
    const stats = { worldBytes: 0 };
    assert.ok(runs.queue(batch, stats));
    runs.flush(tree, null, stats, assert.fail);
    assert.equal(stats.worldBytes, tree.packet.length * 8);
    return tree.packet;
  };
  assert.equal(draw().length, 4100);
  batch.objects[200].material.color.g = 0.25;
  batch.objects[700].matrixWorld.__tideMatrixStorage.__tideMatrixStamp++;
  assert.deepEqual(draw(), [0, 21, 7, -2, 200, 1, 0.25, 1]);
  batch.slot = 9;
  assert.deepEqual(draw(), [0, 21, 9, -1]);
  batch.objects[900].material.color.r = 0.5;
  batch.objects[2].material.color.b = 0;
  batch.slot = 5;
  assert.deepEqual(draw(), [0, 21, 5, -3, 2, 1, 0, 0, 900, 0.5, 0, 1]);
  assert.deepEqual(draw(), []);
  batch.objects[2].material.color.r = 0.75;
  batch.objects[900] = mesh(2000);
  const packet = draw();
  assert.equal(packet.length, 4100);
  assert.equal(packet[4 + 2 * 4 + 1], 0.75);
  assert.equal(packet[4 + 900 * 4], 2000);
  const material = { color: { r: 0.1, g: 0.2, b: 0.3 } };
  for (const o of batch.objects) o.material = material;
  assert.deepEqual(draw(), [0, 21, 5, -2, -1, 0.1, 0.2, 0.3]);
  material.color.g = 0.5;
  assert.deepEqual(draw(), [0, 21, 5, -2, -1, 0.1, 0.5, 0.3]);
  assert.deepEqual(draw(), []);
  batch.objects[300].material = { color: { r: 0.2, g: 0.3, b: 0.4 } };
  material.color.b = 0.25;
  assert.equal(draw().length, 4100);
});

test('prepared ordinals permit palette-only patches and expire after shrink, abort or reorder', () => {
  const runs = new WorldDraws();
  const make = (id) => ({
    id, objects: [mesh(id)], slot: id, drawPass: 1,
    geometry: { solid: true },
    frameSpan: { length: 1, ticket: {}, layout: { revision: 0 } },
  });
  const a = make(1), b = make(2);
  const tree = {
    executeWorld(count, packet) {
      this.packet = [...packet];
      return this.reject ? null : [0, 0, count, 0];
    },
  };
  const fallback = [];
  function draw(...batches) {
    runs.begin(tree);
    const retained = [];
    for (let i = 0; i < batches.length; ) {
      const count = runs.retain(batches, i, 1, {});
      if (count) {
        retained.push(...Array(count).fill(true));
        i += count;
      } else {
        assert.ok(runs.queue(batches[i++], {}));
        retained.push(false);
      }
    }
    runs.flush(tree, null, {}, (_, batch) => {
      fallback.push(batch.id);
      return 0;
    });
    return retained;
  }
  assert.deepEqual(draw(a, b), [false, false]);
  const token = a.worldDraw.token;
  b.slot = 7;
  assert.deepEqual(draw(a, b), [true, true]);
  assert.equal(a.worldDraw.token, token);
  assert.deepEqual(tree.packet, [1, b.id, 7, -1]);
  assert.deepEqual(draw(a), [true]);
  assert.deepEqual(draw(a, b), [true, false]);
  assert.deepEqual(tree.packet.slice(0, 4), [1, b.id, 7, 1]);
  assert.deepEqual(draw(b, a), [false, false]);
  tree.reject = true;
  assert.deepEqual(draw(b, a), [true, true]);
  assert.deepEqual(fallback, [b.id, a.id]);
  tree.reject = false;
  assert.deepEqual(draw(b, a), [false, false]);
  runs.begin(tree);
  // A skipped batch still references its previous list until retirement.
  // Even matching native commands must stop just before that stale draw.
  a.drawPass = 0;
  assert.equal(runs.retain([b, a], 0, 1, {}), 1);
  a.drawPass = 1;
  runs.reset();
  assert.deepEqual(draw(b, a), [false, false]);
});

test('a rejected command range restores only the native subset across intervening live draws', () => {
  const runs = new WorldDraws();
  const tree = {
    executeWorld(count, rows) {
      assert.equal(count, 4);
      this.words = [...rows];
      return this.reject ? null : [0, 0, count, 0];
    },
  };
  const make = (id) => ({
    id, objects: [mesh(id)], slot: id, triangles: id, drawPass: 2,
    geometry: { solid: true },
    frameSpan: { length: 1, ticket: {}, layout: { revision: 0 } },
  });
  const a = make(1), b = make(2), c = make(3), d = make(4);
  const order = [a, b, { objects: [], worldDraw: { token: {} } }, c, d];
  const stats = { framePreparedBatches: 0, framePreparedInstances: 0, geometryReused: 0, worldRetained: 0 };
  runs.begin(tree);
  for (const batch of [a, b, c, d]) assert.ok(runs.queue(batch, stats));
  runs.flush(tree, null, stats, assert.fail);
  runs.begin(tree);
  b.slot = 9;
  assert.equal(runs.retain(order, 0, 2, stats), 2);
  // A live draw can change a later command's dependency after the prefix.
  c.frameSpan.layout.revision++;
  assert.equal(runs.retain(order, 3, 2, stats), 0);
  assert.ok(runs.queue(c, stats));
  assert.equal(runs.retain(order, 4, 2, stats), 1);
  assert.equal(stats.framePreparedBatches, 3);
  assert.equal(stats.framePreparedInstances, 3);
  assert.equal(runs.preparedTriangles, 7);
  tree.reject = true;
  const recovered = [];
  assert.equal(runs.flush(tree, null, stats, (_, batch, slot) => {
    recovered.push([batch.id, slot]);
    return 1;
  }), 4);
  assert.deepEqual(recovered, [[1, 1], [2, 9], [3, 3], [4, 4]]);
  assert.deepEqual(tree.words, [1, 2, 9, -1]);
  runs.begin(tree);
  assert.equal(runs.retain(order, 0, 3, stats), 0);
  assert.equal(runs.preparedTriangles, 0);
  tree.reject = false;
  for (const batch of [a, b, c, d]) assert.ok(runs.queue(batch, stats));
  runs.flush(tree, null, stats, assert.fail);
  assert.equal(tree.words.length, 32);
});
