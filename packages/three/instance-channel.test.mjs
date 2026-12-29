// Exercise the source SDK in isolation, including older host bindings.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { resolve } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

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
