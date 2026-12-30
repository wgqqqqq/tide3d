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
