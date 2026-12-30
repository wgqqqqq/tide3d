import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';
import test from 'node:test';

const core = pathToFileURL(
  resolve(process.env.THREE_DIR || '../three.js', 'build/three.core.js'),
).href;
registerHooks({
  resolve(name, ctx, next) {
    return name === './three.core.js' ? { shortCircuit: true, url: core } : next(name, ctx);
  },
});
const T = await import(core);
const { FrameSchedule, replaySpan } = await import('./scene-frame.js');
const { WorldDraws } = await import('./scene-draws.js');
const { SceneSync } = await import('./scene.js');

function fixture(count = 20) {
  const schedule = new FrameSchedule();
  const g = new T.BoxGeometry(),
    m = new T.MeshStandardMaterial();
  g.computeBoundingSphere();
  const members = Array.from({ length: count }, () => new T.Mesh(g, m));
  for (const mesh of members) {
    mesh.matrixWorld.__tideMatrixStorage = mesh.matrixWorld.elements;
    mesh.matrixWorld.__tideMatrixStorage.__tideMatrixStamp = 1;
  }
  const live = new T.Mesh(g, new T.MeshStandardMaterial({ transparent: true }));
  const objects = [...members.slice(0, 4), live, ...members.slice(4)];
  const batch = {
    id: 3,
    slot: 2,
    objects: members.slice(),
    material: m,
    frameRow: {},
    worldDraw: { data: new Float64Array(0) },
  };
  batch.state = batch.worldDraw;
  const resources = { batches: new Map([['a', batch]]), batch() {} };
  const stats = {
    frameReused: 0,
    frameBytes: 0,
    transferBytes: 0,
    transferCalls: 0,
    culled: 0,
    nativeCulled: 0,
  };
  const begin = () => schedule.begin(objects, true, null, false);
  assert.equal(begin(), undefined);
  schedule.capture(begin(), resources, null, stats);
  assert.equal(stats.frameCaptured, count);
  const plan = begin();
  return { m, g, schedule, begin, objects, plan, members, stats, batch, resources };
}

test('a moving frame keeps live draws between retained spans and sends its member layout once', () => {
  const { schedule, begin, objects, plan, members, stats, batch, resources } = fixture(1100);
  const runs = new WorldDraws();
  const submissions = [],
    validations = [];
  const tree = {
    matchesFrame(planes, rows) {
      assert.equal(planes.length, 48);
      validations.push(rows.length);
      return true;
    },
    executeWorld(n, rows) {
      assert.equal(n, 1);
      submissions.push(rows.length);
      return [0, 0, 1, 0];
    },
  };
  const draw = () => {
    assert.equal(begin(), plan);
    assert(schedule.validate(plan, tree, new T.Frustum(), new T.Frustum(), stats));
    batch.frameSpan = null;
    batch.objects.length = 0;
    for (let i = 0; i < objects.length; ) {
      const span = plan.spans[i];
      if (span) i += replaySpan(span, resources, () => 2, 3, stats);
      else assert.equal(i++, 4);
    }
    assert.deepEqual(batch.objects, members);
    runs.begin(tree);
    assert(runs.queue(batch, stats));
    runs.flush(tree, null, stats, assert.fail);
    runs.reset();
  };
  draw();
  members[1].position.x = 3;
  draw();
  assert.deepEqual(validations, [1100 * 6, 0]);
  assert.deepEqual(submissions, [4 + 1100 * 4, 0]);
  assert.equal(stats.frameReused, 2200);
  schedule.reset();
  assert.equal(Object.hasOwn(members[0], 'boundingSphere'), false);
});

test('camera rejection, changed bounds, material edits, and disposal invalidate the layout', () => {
  const { schedule, plan, stats, begin } = fixture();
  assert.equal(
    schedule.validate(plan, { matchesFrame: () => false }, new T.Frustum(), null, stats),
    false,
  );
  assert.equal(begin().spans, undefined); // Reclassification, no stale replay.
  schedule.reset();
  for (const change of [
    ({ m }) => m.dispose(),
    ({ m }) => (m.roughness = 0.23),
    ({ m }) => m.color.setHex(0x112233),
    ({ g }) => g.setDrawRange(0, 3),
    ({ g }) => (g.boundingSphere.center.z += 0.1),
    ({ members }) => (members[0].castShadow = true),
    ({ members }) => (members[0].material = new T.MeshBasicMaterial()),
  ]) {
    const value = fixture();
    change(value);
    assert.equal(value.begin(), undefined);
    for (const mesh of value.members) assert.equal(Object.hasOwn(mesh, 'boundingSphere'), false);
  }
});

test('visibility reuses observers while a new topology releases them', () => {
  const { schedule, plan, objects, members, stats, resources } = fixture();
  const mesh = members[0];
  const watcher = () => Object.getOwnPropertyDescriptor(mesh, 'material').get;
  const initial = watcher();
  assert.equal(typeof initial, 'function');
  const other = objects.slice(0, -1);
  const begin = () => schedule.begin(other, true, null, false, plan.topology);
  assert.equal(begin(), undefined);
  schedule.capture(begin(), resources, null, stats);
  assert.equal(watcher(), initial);
  assert.equal(begin().members, 19);
  assert.equal(schedule.begin(other, true, null, false, {}), undefined);
  assert.equal(watcher(), undefined);
});

test('sparse edits rejoin the original spans across a live draw, mirror and equal-size swaps', () => {
  const { schedule, begin, objects, plan, members, stats, batch, resources } = fixture(300);
  const mirror = { ...batch, objects: [], id: 4, frameRow: {}, worldDraw: {} };
  mirror.state = mirror.worldDraw;
  const hidden = new Set(),
    reversed = new Set();
  const untouched = plan.spans.at(-1);
  const lastStart = plan.spans.length - 1;
  let uploads = 0;
  function draw(changes) {
    const edits = Uint32Array.from(changes, ([index, destination]) => {
      if (!destination) hidden.add(index);
      else hidden.delete(index);
      if (destination === mirror) reversed.add(index);
      else reversed.delete(index);
      return (index << 1) | Number(!!destination);
    });
    const tree = {
      matchesFrame(planes, rows, sparse) {
        assert.equal(sparse, true);
        if (rows.length) uploads++;
        return edits.length ? edits : true;
      },
    };
    const statsNow = { ...stats, frameChanges: 0 };
    const layoutBytes = plan.packet.byteLength;
    assert.equal(begin(), plan);
    assert(schedule.validate(plan, tree, new T.Frustum(), null, statsNow));
    assert.equal(statsNow.frameChanges, changes.length);
    assert.equal(statsNow.frameTests, members.length);
    assert.equal(statsNow.frameBytes, 192 + edits.byteLength + layoutBytes);
    for (const b of [batch, mirror]) {
      b.objects.length = 0;
      b.frameSpan = null;
    }
    const live = [];
    for (let i = 0; i < objects.length; ) {
      const span = plan.spans[i];
      if (span) {
        i += replaySpan(span, resources, () => 0, 1, statsNow);
        continue;
      }
      live.push(i);
      if (plan.mask?.[i] === 1) {
        const resolved = reversed.has(members.indexOf(objects[i])) ? mirror : batch;
        resolved.objects.push(objects[i]);
        plan.batches[i] = resolved;
      }
      i++;
    }
    const expected = [4, ...changes.map(([i]) => (i < 4 ? i : i + 1))].sort((a, b) => a - b);
    assert.deepEqual(live, expected);
    assert.deepEqual(
      batch.objects,
      members.filter((_, i) => !hidden.has(i) && !reversed.has(i)),
    );
    assert.deepEqual(
      mirror.objects,
      members.filter((_, i) => reversed.has(i)),
    );
    assert.equal(statsNow.frameReused, members.length - changes.length);
    if (plan.pending) schedule.commit(plan);
    assert.equal(plan.spans[lastStart], untouched);
    for (const b of [batch, mirror])
      assert.equal(plan.signatures.get(b)?.length ?? 0, b.objects.length);
  }
  draw([]);
  draw([
    [0, null],
    [3, null],
    [4, mirror],
    [5, null],
    [131, null],
    [132, mirror],
  ]);
  draw([]);
  const ticket = batch.frameSpan.ticket;
  draw([
    [0, batch],
    [1, null],
    [4, batch],
    [6, mirror],
    [131, batch],
    [133, null],
  ]);
  assert.notEqual(plan.signatures.get(batch).ticket, ticket);
  draw([]);
  draw([
    [1, batch],
    [3, batch],
    [5, batch],
    [6, batch],
    [132, batch],
    [133, batch],
  ]);
  draw([]);
  assert.deepEqual(batch.objects, members);
  assert.equal(uploads, 1);
  schedule.reset();
});

test('failed patches drop the plan and release all input guards', () => {
  for (const rejected of [true, false]) {
    const { schedule, plan, stats, begin, members } = fixture();
    const tree = { matchesFrame: () => new Uint32Array([1]) };
    assert(schedule.validate(plan, tree, new T.Frustum(), null, stats));
    if (rejected)
      schedule.reset(); // host rejected the draw
    else schedule.commit(plan); // an entering draw could not obtain a resident batch
    assert.equal(begin(), undefined);
    assert.equal(Object.hasOwn(members[0], 'boundingSphere'), false);
  }
});

function nativeScene(materials, count) {
  const scene = new T.Scene(),
    camera = new T.PerspectiveCamera(60, 1, 0.1, 100),
    sync = new SceneSync(),
    g = new T.BoxGeometry();
  camera.position.z = 8;
  const objects = Array.from(
    { length: count },
    (_, i) => new T.Mesh(g, materials[i % materials.length]),
  );
  scene.add(...objects);
  g.computeBoundingSphere();
  const host = { result: true, accept: true };
  const tree = {
    scan(root) {
      root.updateMatrixWorld();
      const slots = [root, ...objects];
      for (const o of slots)
        for (const matrix of [o.matrix, o.matrixWorld]) {
          matrix.__tideMatrixStorage = matrix.elements;
          matrix.elements.__tideMatrixStamp = 1;
        }
      return { slots, nodes: slots.length, branches: [], skins: [], updates: 0 };
    },
    delta(slots) {
      scene.updateMatrixWorld();
      return { nodes: slots.length, updates: 0 };
    },
    collect() {
      return { objects, visited: count + 1, candidates: count, skies: 0, lights: [] };
    },
    matchesFrame(_planes, rows) {
      host.layoutSize = rows.length;
      return host.result;
    },
    executeWorld: () => [0, 0, 0, 0],
  };
  const backend = {
    createTransformTree: () => tree,
    upload() {},
    remove() {},
    sync: () => 0,
    render_materials() {
      return this.render();
    },
    render() {
      if (host.accept instanceof Error) throw host.accept;
      return host.accept;
    },
    instances: () => 0,
    draws: () => 0,
    dispatches: () => 0,
    path: () => 'Direct',
    adapter: () => 'test',
  };
  const info = { render: { frame: 0 }, warnings: [] };
  function draw() {
    sync.draw(backend, scene, camera, 64, 64, 0, info, { enabled: false });
    return info.tide;
  }
  return { host, objects, sync, draw, info };
}

test('alternating style edits keep both resident group positions', () => {
  const materials = [0.1, 0.6].map((roughness) => new T.MeshStandardMaterial({ roughness }));
  const { sync, draw } = nativeScene(materials, 1024);
  assert.equal(draw().worldBytes, 32832);
  assert.equal(draw().worldBytes, 0);
  for (let i = 0; i < 6; i++) {
    materials[i % 2].roughness += 0.05;
    const result = draw();
    assert.equal(result.geometryUploads, 0);
    assert.equal(result.materialEdits, 1);
    assert.equal(result.worldRebuilds, 0);
    assert.equal(result.worldBytes, 0);
  }
  sync.dispose();
});

test('scene submission patches culled and reflected members and recovers from rejection', () => {
  const { host, objects, sync, draw, info } = nativeScene([new T.MeshBasicMaterial()], 20);
  draw();
  assert.equal(draw().frameCaptured, 20);
  objects[1].position.x = 100;
  objects[2].scale.x = -1;
  host.result = new Uint32Array([2, 5]);
  assert.equal(draw().frameScanned, 2);
  assert.equal(info.tide.frameReused, 18);
  assert.equal(info.tide.culled, 1);
  assert.equal(info.render.triangles, 19 * 12);
  host.result = true;
  assert.equal(draw().frameReused, 20);
  assert.equal(info.tide.culled, 1);
  assert.equal(info.tide.worldRebuilds, 0);
  objects[1].position.x = 0;
  objects[2].scale.x = 1;
  host.result = new Uint32Array([3, 5]);
  assert.equal(draw().frameChanges, 2);
  assert.equal(info.render.triangles, 20 * 12);
  host.result = true;
  assert.equal(draw().frameReused, 20);
  assert.equal(info.tide.worldRebuilds, 0);
  for (const failure of [false, new Error('host interrupted')]) {
    host.result = new Uint32Array([0]);
    host.accept = failure;
    if (failure) assert.throws(draw, /host interrupted/);
    else draw();
    assert.equal(host.layoutSize, 0);
    assert.equal(Object.hasOwn(objects[0], 'boundingSphere'), false);
    host.accept = true;
    host.result = true;
    assert.equal(draw().frameScanned, 20);
    assert.equal(draw().frameCaptured, 20);
    assert.equal(draw().frameReused, 20);
    // The Rust baseline advanced before submission. Replace it in full
    // even though the camera and topology did not change during recovery.
    assert.equal(host.layoutSize, 20 * 6);
    assert.equal(info.render.triangles, 20 * 12);
  }
  host.result = false;
  assert.equal(draw().frameFallbacks, 1);
  assert.equal(info.tide.frameScanned, 20);
  sync.dispose();
});
