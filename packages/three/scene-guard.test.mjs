import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { resolve } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

const core = pathToFileURL(
  resolve(process.env.THREE_DIR || '../three.js', 'build/three.core.js'),
).href;
registerHooks({
  resolve(name, ctx, next) {
    return name === './three.core.js' ? { shortCircuit: true, url: core } : next(name, ctx);
  },
});
const T = await import(core);
const { sceneGuard, watchDraw } = await import('./scene-guard.js');

function box(material = new T.MeshStandardMaterial()) {
  const g = new T.BoxGeometry();
  g.computeBoundingSphere();
  return new T.Mesh(g, material);
}

test('draw subscriptions report direct edits without version bumps', () => {
  for (const type of [T.MeshBasicMaterial, T.MeshLambertMaterial, T.MeshStandardMaterial]) {
    const m = new type({ alphaTest: 0.1 });
    const mesh = box(m);
    const version = m.version;
    for (const change of [
      () => (m.alphaTest = 0.2),
      () => (m.opacity = 0.7),
      () => (m.color.b = 0.25),
      () => m.color.setHex(0x112233),
      () => (m.color = m.color.clone()),
      () => (m.depthWrite = false),
      () => (m.side = T.DoubleSide),
      () => (m.visible = false),
      () => (m.transparent = true),
    ]) {
      let calls = 0;
      const guard = watchDraw(mesh, () => calls++);
      assert.equal(guard.valid(), true);
      change();
      assert.ok(calls, change.toString());
      assert.equal(guard.valid(), false);
      guard.release();
      assert.equal(m.version, version);
    }
    assert.equal(
      watchDraw(mesh, () => {}),
      null,
    );
  }
});

test('geometry, bounds, mesh and material writes identify the changed resource', () => {
  const object = box();
  const { geometry: g, material: m } = object;
  const { boundingSphere: sphere, attributes, drawRange, index } = g;
  const events = [];
  const guard = watchDraw(object, (resource) => events.push(resource));
  object.position.x++;
  object.layers.enable(4);
  object.updateMatrixWorld();
  const derived = Object.create(m);
  derived.opacity = 0.2;
  assert.equal(m.opacity, 1);
  assert.equal(events.length, 0);
  assert.ok(guard.valid());
  const write = (o, key, value) => {
    o[key] = value;
    assert.equal(events.length, 1, key);
    assert.equal(events.pop(), o, key);
    assert.equal(guard.valid(), false);
  };
  write(object, 'castShadow', true);
  write(object, 'receiveShadow', true);
  write(object, 'renderOrder', 1);
  write(object, 'frustumCulled', false);
  write(object, 'morphTargetInfluences', [1]);
  write(m, 'metalness', 0.9);
  write(m, 'roughness', 0.7);
  write(m.emissive, 'r', 1);
  write(m, 'emissiveIntensity', 2);
  write(m, 'emissive', new T.Color());
  write(m, 'alphaMap', new T.Texture());
  write(m, 'map', new T.Texture());
  write(drawRange, 'start', 3);
  write(drawRange, 'count', 12);
  write(sphere.center, 'z', 5);
  write(sphere, 'radius', 8);
  write(sphere, 'center', new T.Vector3());
  write(g, 'boundingSphere', sphere.clone());
  write(index, 'count', 18);
  write(attributes.position, 'count', 9);
  write(attributes, 'position', attributes.position.clone());
  write(g, 'index', null);
  write(g, 'attributes', {});
  write(g, 'drawRange', { start: 0, count: 3 });
  write(object, 'geometry', new T.BoxGeometry());
  write(object, 'material', new T.MeshBasicMaterial());
  guard.release();
  assert.equal(m.roughness, 0.7);
  assert.equal(object.material.isMeshBasicMaterial, true);
});

test('residual checks run once per distinct material or geometry in a block', () => {
  const first = box(new T.MeshBasicMaterial());
  const { geometry: g, material: m } = first;
  const second = new T.Mesh(g, m);
  for (const change of [
    () => g.deleteAttribute('position'),
    () => (m.normalMap = new T.Texture()),
    () => (m.onBeforeCompile = () => {}),
  ]) {
    const position = g.attributes.position;
    const block = new Map();
    let calls = 0;
    const dirty = () => calls++;
    const a = watchDraw(first, dirty, block);
    const b = watchDraw(second, dirty, block);
    assert.ok(a.hasPoll);
    assert.equal(b.hasPoll, false);
    assert.ok(a.valid());
    change();
    assert.equal(a.valid(), false);
    m.color.r *= 0.5;
    assert.equal(calls, 1);
    second.renderOrder++;
    assert.equal(calls, 2);
    a.release();
    b.release();
    assert.equal(block.size, 0);
    delete m.normalMap;
    delete m.onBeforeCompile;
    g.setAttribute('position', position);
  }
});

test('shared draw and retained guard subscriptions release independently', () => {
  const mesh = box();
  const scene = new T.Scene().add(mesh);
  const { material: m, geometry: g } = mesh;
  const original = Object.getOwnPropertyDescriptor(m, 'opacity');
  const retained = sceneGuard(scene, { owns: () => true, valid: () => true }, false);
  const keys = Object.keys(mesh);
  const a = [],
    b = [];
  const first = watchDraw(mesh, (resource) => a.push(resource));
  const second = watchDraw(mesh, (resource) => b.push(resource));
  assert.ok(retained.valid() && first.valid() && second.valid());
  assert.deepEqual(Object.keys(mesh), keys);
  g.attributes.position.needsUpdate = true;
  assert.equal(retained.valid(), false);
  assert.ok(first.valid() && second.valid());
  m.dispose();
  assert.equal(first.valid(), false);
  assert.equal(second.valid(), false);
  first.release();
  first.release();
  retained.release();
  g.dispose();
  m.opacity = 0.5;
  assert.deepEqual(a, [m]);
  assert.deepEqual(b, [m, g, m]);
  second.release();
  assert.deepEqual(Object.getOwnPropertyDescriptor(m, 'opacity'), { ...original, value: 0.5 });
  assert.equal(Object.hasOwn(mesh, 'boundingSphere'), false);
  m.dispose();
  assert.equal(b.length, 3);
});

test('first object-specific bound restores an ordinary field and invalidates both views', () => {
  const mesh = box();
  const guards = [watchDraw(mesh, () => {}), watchDraw(mesh, () => {})];
  const sphere = new T.Sphere();
  mesh.boundingSphere = sphere;
  for (const guard of guards) {
    assert.equal(guard.valid(), false);
    guard.release();
  }
  assert.deepEqual(Object.getOwnPropertyDescriptor(mesh, 'boundingSphere'), {
    value: sphere,
    writable: true,
    enumerable: true,
    configurable: true,
  });
  assert.equal(
    watchDraw(mesh, () => {}),
    null,
  );
});

test('unobservable or unsupported draws fall back without leaving partial subscriptions', () => {
  class Custom extends T.MeshStandardMaterial {
    get alphaTest() {
      return this.userData.threshold ?? 0;
    }
  }
  const frozen = box();
  Object.freeze(frozen.geometry.boundingSphere.center);
  const accessor = box();
  Object.defineProperty(accessor.material, 'roughness', { get: () => 0.5 });
  for (const mesh of [
    frozen,
    accessor,
    box(new Custom()),
    box(Object.seal(new T.MeshBasicMaterial())),
    box(new T.MeshPhysicalMaterial()),
    box(new T.MeshStandardMaterial({ map: new T.Texture() })),
    box(new T.MeshPhongMaterial()),
    new T.InstancedMesh(new T.BoxGeometry(), new T.MeshBasicMaterial(), 1),
  ]) {
    const block = new Map();
    const initial = Object.getOwnPropertyDescriptor(mesh, 'geometry');
    assert.equal(
      watchDraw(mesh, () => {}, block),
      null,
    );
    assert.equal(block.size, 0);
    assert.deepEqual(Object.getOwnPropertyDescriptor(mesh, 'geometry'), initial);
    assert.equal(Object.getOwnPropertyDescriptor(mesh.material.color, 'r').get, undefined);
  }
});

test('native frame plans retain vertex-colored meshes until the channel or HDR mode changes', async () => {
  const { FrameSchedule } = await import('./scene-frame.js');
  const { material, geometry } = box(new T.MeshStandardMaterial({ vertexColors: true }));
  const rgb = new T.Float32BufferAttribute(new Float32Array(geometry.attributes.position.count * 3), 3);
  const objects = Array.from({ length: 20 }, () => new T.Mesh(geometry, material));
  const worldDraw = {};
  const batch = { objects, worldDraw, state: worldDraw, frameRow: {} };
  for (const change of [
    () => geometry.deleteAttribute('color'),
    () => (rgb.array = new Uint8Array(rgb.array.length)),
    () => geometry.setAttribute('color', rgb.clone()),
    () => (material.vertexColors = false),
  ]) {
    material.vertexColors = true;
    rgb.array = new Float32Array(rgb.array.length);
    geometry.setAttribute('color', rgb);
    const schedule = new FrameSchedule();
    const begin = () => schedule.begin(objects, false, null, true);
    assert.equal(begin(), undefined);
    const plan = begin();
    schedule.capture(plan, { batches: new Map([['mesh', batch]]) }, null, {});
    assert.equal(plan.members, 20);
    rgb.needsUpdate = true; // Geometry upload checks the revision independently.
    assert.equal(begin(), plan);
    change();
    assert.equal(begin(), undefined);
    assert.equal(Object.hasOwn(objects[0], 'boundingSphere'), false);
    schedule.reset();
  }
});
