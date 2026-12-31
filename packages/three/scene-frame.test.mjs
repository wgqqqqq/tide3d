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
  const resources = { batches: new Map([['a', batch]]), renewBatch() {} };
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
  const host = { result: true, accept: true, removed: [] };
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
    collect(nodes, flags, edits, layers, mask, sparse) {
      assert.equal(sparse, true);
      const visible = objects.filter((o) => o.visible && o.layers.mask & mask);
      const result = { visited: count + 1, candidates: visible.length };
      if (!host.previous || flags.length) {
        host.previous = new Set(visible);
        return { ...result, objects: visible, skies: 0, lights: [] };
      }
      const next = new Set(visible);
      const changes = [];
      let rank = 0;
      for (const o of objects) {
        if (next.has(o) !== host.previous.has(o))
          changes.push(rank, (nodes.indexOf(o) << 1) | Number(next.has(o)));
        if (host.previous.has(o)) rank++;
      }
      if (changes.length) result.changes = Uint32Array.from(changes);
      host.previous = next;
      return result;
    },
    matchesFrame(_planes, rows) {
      host.layoutSize = rows.length;
      return host.result;
    },
    executeWorld(count, rows) {
      if (count && rows[3] > 0)
        host.primary = Array.from({ length: rows[3] }, (_, i) => rows[4 + i * 4]);
      return [0, 0, 0, 0];
    },
  };
  const backend = {
    createTransformTree: () => tree,
    upload() {},
    remove(id) { host.removed.push(id); },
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

test('candidate swaps preserve order across spans, culling, reflection and hidden edits', () => {
  const { host, objects, sync, draw, info } = nativeScene([new T.MeshStandardMaterial()], 300);
  objects[1].visible = false;
  objects[2].layers.set(31);
  const expected = () =>
    objects
      .filter((o) => o.visible && o.layers.mask & 1 && o.position.x < 100 && o.scale.x > 0)
      .map((o) => o.id);
  draw();
  assert.equal(draw().frameCaptured, 298);
  assert.equal(draw().frameReused, 298);
  objects[1].visible = true;
  objects[2].layers.set(0);
  objects[3].visible = false;
  objects[130].layers.set(31);
  const swapped = draw();
  assert.equal(swapped.extractionMapped, 2);
  assert.equal(swapped.extractionChanges, 4);
  assert.equal(swapped.frameCandidateChanges, 4);
  assert.equal(swapped.frameReused, 296);
  assert.equal(swapped.frameScanned, 2);
  assert.equal(host.layoutSize, 0);
  assert.deepEqual(host.primary, expected());
  objects[0].visible = false;
  objects[3].visible = true;
  objects[130].layers.set(0);
  objects[132].position.x = 100;
  objects[133].scale.x = -1;
  // Native indices are those of the initial layout. Ignore a winding
  // change for the removed member while patching two retained members.
  host.result = new Uint32Array([1, 260, 263]);
  const mixed = draw();
  assert.equal(mixed.frameChanges, 2);
  assert.equal(mixed.frameCandidateChanges, 3);
  assert.equal(mixed.culled, 1);
  assert.equal(info.render.triangles, 298 * 12);
  assert.deepEqual(host.primary, expected());
  host.result = true;
  assert.equal(draw().frameScanned, 4);
  objects[0].material = new T.MeshStandardMaterial({ roughness: 0.3 });
  objects[0].visible = true;
  const fresh = draw();
  assert.equal(fresh.frameInputInvalidations, 1);
  assert.equal(fresh.frameScanned, 300);
  assert.equal(fresh.materialSlots, 3); // Ordinary, reflected and replacement materials.
  assert.equal(info.render.triangles, 299 * 12);
  sync.dispose();
});

test('shared component edits and candidate changes keep unrelated members on the same plan', () => {
  const { host, objects, sync, draw } = nativeScene([new T.MeshStandardMaterial()], 128);
  const a = new T.MeshStandardMaterial(),
    b = new T.MeshStandardMaterial();
  objects[1].material = a;
  objects[5].material = b;
  b.emissive = a.emissive;
  draw();
  assert.equal(draw().frameCaptured, 128);
  draw();
  a.emissive.setHex(0xff0000);
  b.emissive.setHex(0x00ff00);
  objects[18].visible = false;
  const result = draw();
  assert.equal(result.frameLiveChanges, 2);
  assert.equal(result.frameCandidateChanges, 1);
  assert.equal(result.frameReused, 125);
  assert.equal(result.materialSlots, 2);
  assert.equal(result.frameInputInvalidations, 0);
  assert.equal(host.layoutSize, 0);
  b.emissive.setHex(0);
  const merged = draw();
  assert.equal(merged.materialSlots, 1);
  assert.equal(merged.frameScanned, 2);
  assert.equal(draw().frameReused, 127);
  for (let i = 20; i < 64; i++) objects[i].visible = false;
  const full = draw();
  assert.equal(full.frameReused, 0);
  assert.equal(full.frameScanned, 83);
  sync.dispose();
});

test('repeated sparse toggles match a full traversal before and after the cumulative budget', () => {
  const { host, objects, sync, draw, info } = nativeScene([new T.MeshBasicMaterial()], 96);
  draw();
  draw();
  let patched = 0,
    captured = 0;
  for (let step = 0; step < 90; step++) {
    if (step % 3 !== 2) {
      for (let j = 0; j <= step % 4; j++) {
        const object = objects[(step * 37 + j * 11) % 96];
        if (step % 2) object.layers.toggle(0);
        else object.visible = !object.visible;
      }
    }
    const stats = draw();
    const expected = objects.filter((o) => o.visible && o.layers.mask & 1).map((o) => o.id);
    assert.deepEqual(host.primary, expected);
    assert.equal(info.render.triangles, expected.length * 12);
    assert.equal(stats.frameScanned + stats.frameReused, expected.length);
    if (stats.frameCandidateChanges) patched++;
    if (stats.frameCaptured) captured++;
  }
  assert.ok(patched > 20 && captured > 1);
  sync.dispose();
});

test('guarded and live owners share one batch through culling, re-entry and disposal', (t) => {
  const main = new T.MeshStandardMaterial();
  const { objects, sync, host, draw } = nativeScene([main], 32);
  t.after(() => sync.dispose());
  const live = main.clone(), other = main.clone();
  objects[8].material = live;
  objects[12].material = other;
  assert.equal(draw().geometryUploads, 1);
  const late = other._listeners.dispose[0];
  assert.equal(draw().frameCaptured, 32);
  live.color.setHex(0x123456);
  const mixed = draw();
  assert.equal(mixed.frameReused, 31);
  assert.equal(mixed.materialSlots, 1);
  assert.equal(other._listeners.dispose.length, 2); // Frame guard and batch.
  // The native index stays fixed when a different member becomes live.
  host.result = Uint32Array.of(12 << 1);
  assert.equal(draw().culled, 1);
  assert.equal(other._listeners.dispose.length, 1);
  host.result = Uint32Array.of((12 << 1) | 1);
  assert.equal(draw().culled, 0);
  host.result = true;
  assert.equal(draw().frameReused, 32);
  assert.equal(other._listeners.dispose.length, 2);
  late();
  assert.deepEqual(host.removed, []);
  other.dispose();
  assert.equal(host.removed.length, 1);
  assert.equal(draw().geometryUploads, 1);
  // Only the disposed material stays live. The edited tint has rejoined.
  assert.equal(draw().frameCaptured, 31);
  assert.equal(draw().frameReused, 31);
  live.dispose();
  assert.equal(host.removed.length, 2);
  assert.equal(draw().geometryUploads, 1);
  draw();
  draw();
  objects[0].geometry.dispose();
  assert.equal(host.removed.length, 3);
  assert.equal(new Set(host.removed).size, 3);
  sync.dispose();
  for (const owner of [main, live, other, objects[0].geometry])
    assert.equal(owner._listeners.dispose.length, 0);
});

test('one prepared draw covers multiple spans and repacks only on actual layout changes', (t) => {
  const { draw, objects, sync, info } = nativeScene([new T.MeshStandardMaterial()], 384);
  t.after(() => sync.dispose());
  const g = objects[0].geometry;
  draw();
  assert.equal(draw().frameCaptured, 384);
  draw(); // Attach the prepared record to the validated membership ticket.
  const steady = () => {
    const frame = draw();
    assert.equal(frame.framePreparedBatches, 1);
    assert.equal(frame.framePreparedInstances, 384);
    assert.equal(frame.geometryReused, 1);
    assert.equal(frame.worldBytes, 0);
    assert.equal(info.render.triangles, 384 * 12);
  };
  steady();
  objects[10].position.x = 2;
  steady(); // The native transform plan still executes on every draw.
  for (const change of [
    () => { g.attributes.position.needsUpdate = true; },
    () => { g.attributes.uv.array = g.attributes.uv.array.slice(); },
    () => { g.attributes.normal.normalized = true; },
    () => { g.index.needsUpdate = true; },
  ]) {
    change();
    const frame = draw();
    assert.equal(frame.frameReused, 384);
    assert.equal(frame.framePreparedBatches, 0);
    assert.equal(frame.geometryUploads, 1);
    steady();
  }
  g.setAttribute('normal', g.attributes.normal.clone());
  assert.equal(draw().geometryUploads, 1);
  g.attributes.normal.needsUpdate = true;
  assert.equal(draw().geometryUploads, 1);
  g.deleteAttribute('uv');
  assert.equal(draw().geometryUploads, 1);
});

test('a live suffix cannot mutate the retained prefix or skip its own instance update', (t) => {
  const guarded = new T.MeshBasicMaterial();
  const live = guarded.clone();
  const { draw, sync, host, objects, info } = nativeScene([guarded], 32);
  t.after(() => sync.dispose());
  objects.at(-1).material = live;
  draw();
  draw();
  draw();
  assert.equal(draw().framePreparedInstances, 32);
  for (let i = 0; i < 10; i++) {
    live.color.r = i / 10;
    const mixed = draw();
    assert.equal(mixed.frameReused, 31);
    assert.equal(mixed.framePreparedBatches, 0);
    assert.equal(mixed.worldBytes, 64);
    assert.equal(info.render.triangles, 32 * 12);
  }
  objects.at(-1).visible = false;
  draw();
  assert.equal(draw().framePreparedInstances, 31);
  objects.at(-1).visible = true;
  assert.equal(draw().framePreparedInstances, 0);
  assert.deepEqual(host.primary, objects.map((o) => o.id));
  assert.equal(info.render.triangles, 32 * 12);
  guarded.dispose();
  assert.equal(draw().geometryUploads, 1);
});

test('prepared rows release on geometry or material replacement and reject stale buffers', (t) => {
  const { draw, objects, sync, host, info } = nativeScene([new T.MeshStandardMaterial()], 24);
  t.after(() => sync.dispose());
  const g = objects[0].geometry;
  const position = g.attributes.position;
  const old = objects[0].material;
  draw();
  draw();
  draw();
  assert.equal(draw().framePreparedInstances, 24);
  const replacement = position.clone();
  g.setAttribute('position', replacement);
  assert.equal(draw().geometryUploads, 1);
  draw();
  draw();
  assert.equal(draw().framePreparedInstances, 24);
  position.needsUpdate = true;
  assert.equal(draw().framePreparedInstances, 24);
  replacement.needsUpdate = true;
  assert.equal(draw().geometryUploads, 1);
  assert.equal(draw().framePreparedInstances, 24);
  g.dispose();
  assert.equal(host.removed.length, 1);
  assert.equal(draw().geometryUploads, 1);
  draw();
  draw();
  const second = new T.BoxGeometry();
  second.computeBoundingSphere();
  for (const o of objects) o.geometry = second;
  assert.equal(draw().geometryUploads, 1);
  assert.equal(info.tide.framePreparedBatches, 0);
  assert.equal(host.removed.length, 2);
  const fresh = old.clone();
  for (const o of objects) o.material = fresh;
  draw();
  old.dispose();
  assert.equal(host.removed.length, 2);
  fresh.dispose();
  assert.equal(host.removed.length, 3);
});

test('a retained multi-span owner set admits and then releases a new live material', (t) => {
  const first = new T.MeshStandardMaterial();
  const last = first.clone(), newcomer = first.clone();
  const { draw, sync, host, objects } = nativeScene([first], 260);
  t.after(() => sync.dispose());
  objects[258].material = last;
  objects[154].material = newcomer;
  objects[154].visible = false;
  draw();
  assert.equal(draw().frameCaptured, 259);
  draw();
  assert.equal(draw().framePreparedInstances, 259);
  // A new vertex upload must not drop the batch's existing subscriptions.
  objects[0].geometry.attributes.position.needsUpdate = true;
  assert.equal(draw().geometryUploads, 1);
  assert.equal(first._listeners.dispose.length, 2);
  assert.equal(last._listeners.dispose.length, 2);
  objects[154].visible = true;
  const mixed = draw();
  assert.equal(mixed.frameScanned, 1);
  assert.equal(mixed.framePreparedInstances, 0);
  assert.equal(newcomer._listeners.dispose.length, 1);
  assert.equal(first._listeners.dispose.length, 2);
  assert.equal(last._listeners.dispose.length, 2);
  assert.deepEqual(host.primary, objects.map((o) => o.id));
  objects[154].visible = false;
  draw();
  assert.equal(draw().framePreparedInstances, 259);
  newcomer.dispose();
  assert.deepEqual(host.removed, []);
  last.dispose();
  assert.equal(host.removed.length, 1);
  assert.equal(draw().geometryUploads, 1);
});

test('dense color fallback leaves unrelated same-value writes eligible for recapture', (t) => {
  const stable = new T.MeshStandardMaterial({ color: 0x8f55ab });
  const animated = stable.clone();
  const { draw, sync } = nativeScene([stable, animated], 64);
  t.after(() => sync.dispose());
  draw();
  assert.equal(draw().frameCaptured, 64);
  animated.emissive.setHex(0x271195);
  stable.color.setHex(0x8f55ab);
  assert.equal(draw().frameInputInvalidations, 1);
  assert.equal(draw().frameCaptured, 32);
  animated.emissive.setHex(0);
  const mixed = draw();
  assert.equal(mixed.frameReused, 32);
  assert.equal(mixed.frameScanned, 32);
  assert.equal(mixed.materialSlots, 1);
});

test('merged spans detach at each live insertion and reject equal-sized membership swaps', (t) => {
  const { draw, sync, host, objects } = nativeScene([new T.MeshStandardMaterial()], 420);
  t.after(() => sync.dispose());
  const expected = () => objects.filter((o) => o.visible).map((o) => o.id);
  objects[10].visible = objects[277].visible = false;
  draw();
  assert.equal(draw().frameCaptured, 418);
  draw();
  assert.equal(draw().framePreparedInstances, 418);
  // The earlier insertion must copy only its prefix. Later ranges append
  // after the live member, even when inserting again in another range.
  objects[10].visible = objects[277].visible = true;
  assert.equal(draw().frameScanned, 2);
  assert.deepEqual(host.primary, expected());
  objects[10].visible = objects[277].visible = false;
  draw();
  assert.equal(draw().framePreparedInstances, 418);
  objects[26].visible = objects[370].visible = false;
  objects[10].visible = objects[277].visible = true;
  assert.equal(draw().worldRebuilds, 1);
  assert.deepEqual(host.primary, expected());
  objects[10].visible = objects[277].visible = false;
  draw();
  assert.equal(draw().framePreparedInstances, 416);
  assert.deepEqual(host.primary, expected());
});

test('replaying a prepared draw observes a newly installed material accessor', (t) => {
  const { draw, objects, sync } = nativeScene([new T.MeshBasicMaterial()], 24);
  t.after(() => sync.dispose());
  for (let i = 0; i < 4; i++) draw();
  assert.equal(draw().framePreparedInstances, 24);
  Object.defineProperty(objects[0], 'material', {
    configurable: true,
    get() { throw Error('late material accessor'); },
  });
  assert.throws(draw, /late material accessor/);
});

test('the active command order survives restyling but drops retired and hidden handles', async () => {
  const { SceneResources } = await import('./scene-resources.js');
  const resources = new SceneResources(null, () => {});
  const backend = { remove() {}, sync() {} };
  const a = new T.Mesh(new T.BoxGeometry(), new T.MeshStandardMaterial());
  const b = new T.Mesh(new T.BoxGeometry(), new T.MeshStandardMaterial());
  let pass = 1;
  function add(key, mesh, oldKey) {
    const batch = resources.batch(key, backend, mesh, null, mesh.material, false, pass, oldKey, 1);
    batch.objects.push(mesh);
    Object.assign(batch, {
      lastPass: 1, lastScene: 1, lastTarget: 0, material: mesh.material,
      source: mesh.geometry, geometry: { solid: true },
      vertexBytes: 256, indexBytes: 16, baseBytes: 4, instanceCapacity: 1,
    });
    return batch;
  }
  const first = add('one', a), second = add('two', b);
  const initial = resources.drawOrder;
  pass++;
  assert.equal(add('restyled', a, 'one'), first);
  assert.equal(resources.drawOrder, initial);
  assert.deepEqual(initial, [first, second]);
  assert.ok(resources.hide(second, 1, 1, 2, { transferCalls: 0 }));
  assert.deepEqual(resources.drawOrder, [first]);
  assert.equal(second.objects.length, 0);
  assert.equal(add('two', b), second);
  assert.notEqual(resources.drawOrder, initial);
  assert.deepEqual(resources.drawOrder, [first, second]);
  a.material.dispose();
  assert.deepEqual(resources.drawOrder, [second]);
  resources.dispose();
  assert.deepEqual(resources.drawOrder, []);
});

test('retained frusta refresh on camera, shadow, layout and tree changes', () => {
  const { schedule, plan, stats } = fixture();
  const camera = new T.Frustum(), shadow = new T.Frustum();
  const lengths = [];
  const tree = {
    retainedPlanes: true,
    matchesFrame(planes) {
      lengths.push(planes.length);
      if (planes.length) assert.equal(planes[3], camera.planes[0].constant);
      if (planes.length === 48) assert.equal(planes[47], shadow.planes[5].constant);
      return true;
    },
  };
  const draw = (light, owner = tree) =>
    assert.equal(schedule.validate(plan, owner, camera, light, stats), true);
  const rows = plan.packet;
  draw(shadow);
  draw(shadow);
  shadow.planes[5].constant++;
  draw(shadow);
  draw(null);
  draw(null);
  camera.planes[0].constant--;
  draw(null);
  draw(shadow);
  draw(shadow, { ...tree });
  plan.packet = rows;
  draw(shadow);
  assert.deepEqual(lengths, [48, 0, 48, 24, 0, 24, 48, 48, 48]);
});

test('an invalidated camera cannot validate or commit its old plan after target disposal', () => {
  const { schedule, plan, stats } = fixture();
  schedule.reset();
  const stale = { matchesFrame: assert.fail };
  assert.equal(schedule.validate(plan, stale, new T.Frustum(), null, stats), false);
  schedule.commit(plan);
});
