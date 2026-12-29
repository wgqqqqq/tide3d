// Exercise the source SDK in isolation, including older host bindings.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { resolve } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import {
  bindInstances,
  instanceSource,
  unbindInstances,
  updateInstances,
} from '../engine/instance-binding.js';
import { submitInstances } from './instances.js';

const core = pathToFileURL(
  resolve(process.env.THREE_DIR || '../three.js', 'build/three.core.js'),
).href;
registerHooks({
  resolve(name, context, next) {
    if (name === './three.core.js') return { shortCircuit: true, url: core };
    return next(name, context);
  },
});
const T = await import(core);
const { SceneSync } = await import('./scene.js');

function fixture() {
  const sync = new SceneSync();
  const scene = new T.Scene();
  const camera = new T.PerspectiveCamera(60, 1, 0.1, 100);
  camera.position.z = 10;
  const mesh = new T.InstancedMesh(new T.BoxGeometry(), new T.MeshBasicMaterial(), 2);
  mesh.setColorAt(0, new T.Color(0xff0000));
  scene.add(mesh);
  const calls = [];
  const backend = {
    upload() {},
    remove() {},
    render: () => false,
    sync(id, slot, parent, transforms, colors) {
      calls.push(['full', id, parent.length, transforms.length, colors.length]);
      return 0;
    },
    sync_channel(id, parent, transforms, colors) {
      calls.push(['channel', id, parent.length, transforms.length, colors.length]);
      return 0;
    },
  };
  const draw = () => {
    calls.length = 0;
    sync.draw(backend, scene, camera, 64, 48, 0, null, { enabled: false }, false, null);
    return calls.slice();
  };
  return { scene, mesh, backend, draw };
}

test('send a single changed instance channel only against a matching retained layout', () => {
  const { mesh, draw } = fixture();
  const full = [['full', 1, 16, 32, 6]];
  assert.deepEqual(draw(), full);
  assert.deepEqual(draw(), []);
  mesh.instanceColor.needsUpdate = true;
  assert.deepEqual(draw(), [['channel', 1, 0, 0, 6]]);
  mesh.instanceMatrix.needsUpdate = true;
  assert.deepEqual(draw(), [['channel', 1, 16, 32, 0]]);
  mesh.instanceMatrix.needsUpdate = mesh.instanceColor.needsUpdate = true;
  assert.deepEqual(draw(), full);
  mesh.position.x++;
  mesh.instanceColor.needsUpdate = true;
  assert.deepEqual(draw(), full);
  mesh.instanceMatrix = mesh.instanceMatrix.clone();
  assert.deepEqual(draw(), full);
  mesh.instanceColor.array = mesh.instanceColor.array.slice();
  assert.deepEqual(draw(), full);
  mesh.geometry.attributes.position.needsUpdate = true;
  mesh.instanceMatrix.needsUpdate = true;
  assert.deepEqual(draw(), full);
  mesh.count = 1;
  assert.deepEqual(draw(), [['full', 1, 16, 16, 3]]);
  mesh.count = 0;
  assert.deepEqual(draw(), []); // Invisible draws are released.
  mesh.count = 2;
  assert.deepEqual(draw(), [['full', 2, 16, 32, 6]]);
  mesh.instanceColor = null;
  assert.deepEqual(draw(), [['full', 2, 16, 32, 0]]);
});

test('shared attributes never share host IDs and a rejected update is retried', () => {
  const { mesh, scene, draw, backend } = fixture();
  const sibling = new T.InstancedMesh(mesh.geometry, mesh.material, 2);
  sibling.instanceMatrix = mesh.instanceMatrix;
  sibling.instanceColor = mesh.instanceColor;
  scene.add(sibling);
  assert.deepEqual(draw(), [
    ['full', 1, 16, 32, 6],
    ['full', 2, 16, 32, 6],
  ]);
  const channel = backend.sync_channel;
  backend.sync_channel = () => {
    throw Error('rejected');
  };
  mesh.instanceColor.needsUpdate = true;
  assert.throws(draw, /rejected/);
  backend.sync_channel = channel;
  assert.deepEqual(draw(), [
    ['channel', 1, 0, 0, 6],
    ['channel', 2, 0, 0, 6],
  ]);
  delete backend.sync_channel;
  mesh.instanceMatrix.needsUpdate = true;
  assert.deepEqual(draw(), [
    ['full', 1, 16, 32, 6],
    ['full', 2, 16, 32, 6],
  ]);
});

test('regional draws borrow the world across native and Wasm, invalidate on parent edit and retry failed frames', async () => {
  const { NetworkFlow, RoadNetwork } = await import('../engine/network.js');
  const { mesh, backend, draw } = fixture();
  mesh.instanceColor = null;
  const previous = globalThis.__tideHost;
  const submitted = [];
  let tick = 0;
  const world = {
    workers: () => 1,
    advanceRegions(steps) {
      tick += steps;
      return new Float64Array([tick, 0, 0, 0, 0, 0, 0, 2, 2]);
    },
    syncRegions(id, slot, parent) {
      submitted.push(['native', id, parent[12], tick]);
      return 136;
    },
  };
  globalThis.__tideHost = {
    createSimulation: () => ({ createNetwork() {}, createRegions: () => world }),
  };
  try {
    const options = {
      agents: [{ from: 0, to: 1, speed: 10 }],
      regions: [
        { x: 0, z: 0 },
        { x: 60, z: 0 },
      ],
    };
    const flow = new NetworkFlow(RoadNetwork.grid(2, 2), options).bind(mesh);
    assert.deepEqual(draw(), []);
    assert.deepEqual(draw(), []);
    assert.deepEqual(submitted, [['native', 1, 0, 0]]);
    mesh.position.x = 5;
    draw();
    assert.deepEqual(submitted.at(-1), ['native', 1, 5, 0]);
    flow.step();
    backend.sync_regions = () => {
      throw Error('upload failed');
    };
    assert.throws(draw, /upload failed/);
    backend.sync_regions = (id, slot, parent, source) => {
      assert.equal(source, world);
      submitted.push(['wasm', id, parent[12], tick]);
      return 136;
    };
    draw();
    assert.deepEqual(submitted.at(-1), ['wasm', 1, 5, 1]);
    assert.equal(submitted.length, 3);
    mesh.instanceMatrix.needsUpdate = true;
    assert.throws(draw, /source owns/);
    flow.dispose();
    assert.deepEqual(draw(), []);
  } finally {
    globalThis.__tideHost = previous;
  }
});

test('an unregistered particle producer owns its mesh until release, including an empty view', () => {
  const { mesh, scene, draw, backend } = fixture();
  mesh.instanceColor = null;
  const parent = new T.Group();
  scene.add(parent);
  parent.add(mesh);
  const frames = [];
  const particles = {
    submit(host, batch, slot, counters, matrix) {
      assert.equal(this, particles);
      assert.equal(host, backend);
      assert.equal(batch.objects[0], mesh);
      assert.equal(slot, batch.slot);
      counters.boundBatches++;
      counters.boundInstances += mesh.count;
      frames.push([mesh.count, matrix[12], mesh[instanceSource].revision]);
      return 0;
    },
  };
  backend.sync_regions = () => assert.fail('an unknown kind must not fall back to a regional view');
  assert.throws(() => bindInstances({}, 'mist', mesh, 2, 1), /submit/);
  assert.throws(() => bindInstances(particles, 'mist', mesh, 2, 3), /capacity/);
  assert.equal(mesh[instanceSource], undefined);
  assert.equal(mesh.frustumCulled, true);
  assert.equal(bindInstances(particles, 'mist', mesh, 2, 0), mesh);
  const source = mesh[instanceSource];
  assert.equal(source.world, particles);
  assert.equal(typeof source.submit, 'function');
  assert.equal(mesh.frustumCulled, false);
  draw();
  assert.deepEqual(frames, []);
  updateInstances(mesh, 1);
  assert.throws(() => updateInstances(mesh, -1), /capacity/);
  assert.throws(() => updateInstances(mesh, 3), /capacity/);
  assert.deepEqual(draw(), []);
  parent.position.x = 5;
  updateInstances(mesh, 2);
  draw();
  assert.deepEqual(frames, [
    [1, 0, 1],
    [2, 5, 2],
  ]);
  mesh.morphTexture = {};
  assert.throws(draw, /instanced morph/);
  mesh.morphTexture = null;
  unbindInstances(mesh);
  unbindInstances(mesh);
  assert.equal(mesh.frustumCulled, true);
  assert.equal(mesh.count, 0);
  assert.equal(mesh[instanceSource], undefined);
  draw();
  assert.equal(frames.length, 2);
  bindInstances(particles, 'mist', mesh, 2, 1);
  assert.notEqual(mesh[instanceSource], source);
  draw();
  assert.deepEqual(frames.at(-1), [1, 5, 0]);
});

test('borrowed view adapters retain only successful submissions for this slot and binding', () => {
  const { mesh } = fixture();
  mesh.instanceColor = null;
  const calls = [];
  const world = {
    syncFlow(id, slot, parent) {
      assert.equal(this, world);
      calls.push(['native', id, slot, parent[12]]);
      return 32;
    },
  };
  const host = {};
  const batch = { id: 9 };
  const counters = {
    transferBytes: 0,
    transferCalls: 0,
    boundBatches: 0,
    boundInstances: 0,
    regionBatches: 0,
    regionInstances: 0,
  };
  const matrix = new T.Matrix4().elements;
  const send = (source, slot) => submitInstances(source, host, batch, slot, counters, matrix);
  bindInstances(world, 'flow', mesh, 2, 2);
  const source = mesh[instanceSource];
  assert.equal(send(source, 3), 32);
  assert.equal(send(source, 3), 0);
  assert.equal(send(source, 4), 32);
  host.sync_flow = function (id, slot, parent, handle) {
    assert.equal(handle, world);
    assert.equal(this, host);
    calls.push(['web', id, slot, parent[12]]);
    return 32;
  };
  matrix[12] = 1 / 3;
  assert.equal(send(source, 4), 32);
  assert.equal(send(source, 4), 0);
  unbindInstances(mesh);
  bindInstances(world, 'flow', mesh, 2, 2);
  assert.equal(send(mesh[instanceSource], 4), 32);
  assert.deepEqual(calls, [
    ['native', 9, 3, 0],
    ['native', 9, 4, 0],
    ['web', 9, 4, Math.fround(1 / 3)],
    ['web', 9, 4, Math.fround(1 / 3)],
  ]);
  assert.deepEqual(counters, {
    transferBytes: 4 * 64,
    transferCalls: 4,
    boundBatches: 6,
    boundInstances: 12,
    regionBatches: 0,
    regionInstances: 0,
  });
  // Old SDK bindings retain their ABI even when the consumer is upgraded.
  const legacy = { world, kind: 'flow', revision: 0, count: 2 };
  assert.equal(send(legacy, 4), 32);
  assert.equal(send(legacy, 4), 0);
  assert.throws(() => send({ world, kind: 'unsupported' }, 4), /submit/);
  assert.equal(send({ world: { submit: () => 17 }, kind: 'kernel' }, 4), 17);
});
