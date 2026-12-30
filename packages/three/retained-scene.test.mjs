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
const { SceneSync } = await import('./scene.js');
const owner = Symbol.for('tide3d.network.regions');

for (const native of [true, false])
  test(
    'retained scene with ' + (native ? 'incremental' : 'complete') + ' material submission',
    () => {
      const scene = new T.Scene(),
        camera = new T.PerspectiveCamera(60, 1, 0.1, 100),
        sync = new SceneSync();
      camera.position.z = 10;
      const mesh = new T.InstancedMesh(new T.BoxGeometry(), new T.MeshBasicMaterial(), 4);
      const box = new T.Mesh(new T.BoxGeometry(), new T.MeshBasicMaterial());
      scene.add(mesh, box);
      mesh.frustumCulled = false;
      const source = (mesh[owner] = {
        matrix: mesh.instanceMatrix,
        array: mesh.instanceMatrix.array,
        version: 0,
        count: 4,
        revision: 0,
        world: {},
      });
      let sends = 0,
        generation = 0,
        replays = 0,
        accept = true,
        edits = 0;
      const backend = {
        createTransformTree: native ? nativeTree : null,
        retained_view: () => generation,
        render_retained(ticket) {
          if (generation !== ticket) return false;
          replays++;
          return accept;
        },
        upload() {},
        remove() {},
        sync: () => 68,
        sync_regions() {
          sends++;
          return mesh.count * 16;
        },
        render() {
          generation++;
          return accept;
        },
        render_materials: native
          ? (_view, _slots, rows) => {
              generation++;
              edits += rows.length;
              return accept;
            }
          : null,
        instances: () => 1 + mesh.count,
        draws: () => 2,
        dispatches: () => 0,
        path: () => 'Direct',
        adapter: () => 'test',
      };
      const info = { render: { frame: 0 }, warnings: [] };
      const draw = (rev, width = 64) => {
        sync.draw(
          backend,
          scene,
          camera,
          width,
          48,
          0,
          info,
          { enabled: false },
          false,
          null,
          0,
          'error',
          null,
          null,
          rev,
        );
        return info.tide.retainedScene;
      };
      assert.equal(draw(0), false);
      assert.equal(draw(0), true);
      assert.equal(info.tide.nodesVisited, 0);
      assert.equal(info.tide.instanceBytes, 0);
      assert.equal(sends, 1);
      if (native) {
        assert.equal(info.tide.transferBytes, 0);
        assert.equal(replays, 1);
        generation++;
        assert.equal(draw(0), true);
        assert.ok(info.tide.materialBytes > 0);
        assert.equal(generation, 3);
        assert.equal(draw(0), true);
        assert.equal(info.tide.transferBytes, 0);
        assert.equal(replays, 2);
        try {
          globalThis.__tideRetainedV30 = true;
          assert.equal(draw(0), false);
          assert.equal(draw(0), true);
          assert.ok(info.tide.transferBytes > 0);
          assert.equal(replays, 2);
        } finally {
          delete globalThis.__tideRetainedV30;
        }
        assert.equal(draw(0), false);
      }
      source.revision++;
      assert.equal(draw(0), true);
      assert.equal(info.tide.regionInstances, 4);
      assert.equal(info.tide.instanceBytes, 64);
      assert.equal(sends, 2);
      camera.position.x++;
      assert.equal(draw(0), false);
      assert.equal(draw(0), true);
      assert.equal(draw(0, 72), false);
      assert.equal(draw(0), false);
      camera.zoom = 2;
      camera.updateProjectionMatrix();
      assert.equal(draw(0), false);
      box.material.fog = false;
      assert.equal(draw(1), false);
      if (native) {
        assert(edits > 0);
        generation++; // Force a full repair after a sparse material upload.
        assert.equal(draw(1), true);
        assert.ok(info.tide.materialBytes > 0);
        assert.equal(info.tide.materialBytes, info.tide.materialSlots * 32);
      }
      assert.equal(draw(1), true);
      const frame = info.render.frame;
      accept = false;
      draw(1);
      assert.equal(info.render.frame, frame);
      accept = true;
      assert.equal(draw(1), false);
      assert.equal(draw(1), true);
      source.count = mesh.count = 0;
      source.revision++;
      assert.equal(draw(1), false);
      source.count = mesh.count = 2;
      source.revision++;
      assert.equal(draw(1), false);
      assert.equal(draw(1), true);
      assert.equal(draw(), false);
      assert.equal(draw(1), false);
      delete mesh[owner];
      assert.equal(draw(1), false);
      assert.equal(draw(1), false);
    },
  );

// Model the native tree's private storage and exposure hook. This stub
// only tests dependency invalidation; Metal replay covers matrix arithmetic.
function nativeTree() {
  return {
    scan(scene) {
      scene.updateMatrixWorld();
      const slots = [];
      scene.traverse((o) => {
        slots.push(o);
        for (const matrix of [o.matrix, o.matrixWorld]) {
          if (matrix.__tideMatrixStorage) continue;
          matrix.__tideMatrixStorage = matrix.elements;
          Object.defineProperty(matrix, 'elements', {
            get() {
              this.__tideHandle?.expose();
              return this.__tideMatrixStorage;
            },
          });
        }
      });
      return { slots, nodes: slots.length, branches: [], skins: [], updates: 0 };
    },
    extract(flags) {
      const slots = Uint32Array.from(Array.from(flags.keys()).filter((i) => flags[i] & 2));
      return { slots, visited: flags.length };
    },
    delta(slots) {
      return { nodes: slots.length, updates: 0 };
    },
  };
}

test('automatic retained views validate three.js edits with Web checks', () => automatic(false));
test('automatic retained views validate three.js edits with native events', () => automatic(true));

function automatic(native) {
  const scene = new T.Scene(),
    camera = new T.PerspectiveCamera(60, 1, 0.1, 100);
  const sync = new SceneSync(),
    info = { render: { frame: 0 }, warnings: [] };
  const sun = new T.DirectionalLight(),
    parent = new T.Group();
  const box = new T.Mesh(new T.BoxGeometry(), new T.MeshStandardMaterial());
  const mesh = new T.InstancedMesh(new T.BoxGeometry(), new T.MeshBasicMaterial(), 4);
  const decor = new T.InstancedMesh(mesh.geometry, mesh.material, 7);
  const source = (mesh[owner] = {
    matrix: mesh.instanceMatrix,
    array: mesh.instanceMatrix.array,
    version: 0,
    count: 4,
    revision: 0,
    world: {},
  });
  mesh.frustumCulled = false;
  camera.position.z = 8;
  parent.add(mesh, box);
  scene.background = new T.Color(0x111111);
  scene.fog = new T.Fog(0x002233, 1, 10);
  scene.add(parent, decor, sun);
  let uploads = 0,
    calls = 0,
    view,
    palette;
  const host = {
    createTransformTree: native ? nativeTree : null,
    upload() {
      uploads++;
    },
    remove() {},
    sync: () => 68,
    sync_regions() {
      calls++;
      return 64;
    },
    render(_width, _height, v, p) {
      view = v;
      palette = p;
      return true;
    },
    instances: () => 12,
    draws: () => 3,
    dispatches: () => 0,
    path: () => 'test',
    adapter: () => 'test',
  };
  const draw = () => {
    sync.draw(
      host,
      scene,
      camera,
      60,
      48,
      0,
      info,
      { enabled: false },
      false,
      null,
      0,
      'error',
      null,
      null,
      null,
    );
    return info.tide.retainedScene;
  };
  assert.equal(draw(), false);
  assert.equal(draw(), true);
  assert.equal(info.tide.retainedChecks, 6);
  assert.equal(info.tide.retainedTracking, native ? 'events' : 'scan');
  const initial = uploads;
  source.revision++;
  assert.equal(draw(), true);
  assert.equal(calls, 2);
  assert.equal(info.tide.nodesVisited, 0);
  assert.equal(uploads, initial);
  function invalidate(fn) {
    fn();
    assert.equal(draw(), false, fn.toString());
    assert.equal(draw(), true, fn.toString());
  }
  invalidate(() => parent.position.x++);
  invalidate(() => (parent.rotation.y = 0.8));
  invalidate(() => (parent.scale.x = 0.6));
  invalidate(() => camera.position.y++);
  invalidate(() => scene.background.setHex(0xffffff));
  assert.equal(view[19], 0xffffff);
  invalidate(() => (sun.intensity = 1.6));
  assert.equal(view[23], Math.fround(1.6));
  invalidate(() => (sun.target.position.z = 1));
  invalidate(() => sun.color.setHex(0xff0000));
  invalidate(() => (scene.fog.far = 90));
  assert.equal(view[32], 90);
  invalidate(() => (box.visible = false));
  invalidate(() => (box.visible = true));
  invalidate(() => box.layers.disableAll());
  invalidate(() => box.layers.enable(0));
  invalidate(() => mesh.material.color.setHex(0x0000ff));
  assert.ok(
    palette.some((v, i) => i % 8 === 0 && v === 0 && palette[i + 1] === 0 && palette[i + 2] === 1),
  );
  invalidate(() => (box.material.roughness = 0.6));
  invalidate(() => box.material.emissive.setHex(0x88ff88));
  invalidate(() => {
    box.material.transparent = true;
    box.material.side = T.DoubleSide;
  });
  assert.equal(info.tide.transparentDoublePasses, 1);
  invalidate(() => (box.material.forceSinglePass = true));
  assert.equal(info.tide.transparentDoublePasses, 0);
  invalidate(() => (box.material.forceSinglePass = false));
  assert.equal(info.tide.transparentDoublePasses, 1);
  invalidate(() => (box.geometry.attributes.position.needsUpdate = true));
  invalidate(() => box.geometry.setDrawRange(0, 12));
  invalidate(() => (decor.instanceMatrix.needsUpdate = true));
  invalidate(() => decor.setColorAt(0, new T.Color(0x555555)));
  invalidate(() => (decor.instanceColor.needsUpdate = true));
  invalidate(() => (box.geometry = new T.BoxGeometry()));
  invalidate(() => (box.material = new T.MeshBasicMaterial()));
  invalidate(() => parent.remove(box));
  invalidate(() => scene.add(box));
  invalidate(() => scene.children.reverse());
  invalidate(() => (decor.count = 5));
  if (native) {
    invalidate(() => mesh.geometry.dispose());
    invalidate(() => mesh.material.dispose());
    const derived = Object.create(mesh.material);
    derived.opacity = 0.25;
    assert.equal(derived.opacity, 0.25);
    assert.equal(mesh.material.opacity, 1);
    assert.equal(draw(), true);
    const previous = mesh.material;
    const sealed = Object.seal(new T.MeshBasicMaterial());
    invalidate(() => (mesh.material = sealed));
    invalidate(() => (sealed.opacity = 0.5));
    const frozen = new T.MeshBasicMaterial();
    invalidate(() => (mesh.material = frozen));
    Object.freeze(frozen);
    assert.throws(() => (frozen.opacity = 0.25), TypeError);
    assert.equal(frozen.opacity, 1);
    invalidate(() => (mesh.material = previous));
    invalidate(() => {
      parent.matrixWorld.elements[12]++;
    });
    invalidate(() => {
      parent.matrixWorld.elements[12]++;
    });
    invalidate(() => {
      scene.add(mesh);
      parent.add(box);
    });
    invalidate(() => {
      parent.visible = false;
    });
    invalidate(() => {
      box.position.y++;
    });
    invalidate(() => {
      parent.visible = true;
    });
    try {
      invalidate(() => {
        globalThis.__tideRetainedScan = true;
      });
      assert.equal(info.tide.retainedTracking, 'scan');
    } finally {
      delete globalThis.__tideRetainedScan;
    }
    assert.equal(draw(), false);
    assert.equal(draw(), true);
    assert.equal(info.tide.retainedTracking, 'events');
    const second = new T.DirectionalLight(0xff00ff);
    invalidate(() => scene.add(second, ...Array.from({ length: 15 }, () => new T.Group())));
    assert.equal(view[22], sun.color.getHex());
    invalidate(() => {
      camera.position.x++;
      scene.children.reverse();
    });
    assert.equal(view[22], second.color.getHex());
  }
  // A manual transform or an unsupported material bypasses automatic reuse.
  box.matrixAutoUpdate = false;
  assert.equal(draw(), false);
  assert.equal(draw(), false);
  invalidate(() => (box.matrixAutoUpdate = true));
  box.material = new T.MeshPhongMaterial();
  assert.equal(draw(), false);
  assert.equal(draw(), false);
  mesh.instanceMatrix.needsUpdate = true;
  assert.throws(draw, /owns/);
}

test('native invalidation fans out to shared views and restores fields after the last release', () => {
  const material = new T.MeshBasicMaterial();
  const geometry = new T.BoxGeometry();
  const descriptor = () => Object.getOwnPropertyDescriptor(material.color, 'r');
  const original = descriptor();
  const view = () => {
    const sync = new SceneSync(),
      scene = new T.Scene(),
      camera = new T.PerspectiveCamera();
    const info = { render: { frame: 0 }, warnings: [] };
    const mesh = new T.InstancedMesh(geometry, material, 1);
    mesh.frustumCulled = false;
    mesh[owner] = {
      matrix: mesh.instanceMatrix,
      array: mesh.instanceMatrix.array,
      version: 0,
      count: 1,
      revision: 0,
      world: {},
    };
    scene.add(mesh);
    let accepted = true;
    const backend = {
      createTransformTree: nativeTree,
      upload() {},
      remove() {},
      sync_regions: () => 16,
      render: () => accepted,
      instances: () => 1,
      draws: () => 1,
      dispatches: () => 0,
      path: () => 'test',
      adapter: () => 'test',
    };
    return {
      draw() {
        sync.draw(
          backend,
          scene,
          camera,
          60,
          48,
          0,
          info,
          {},
          false,
          null,
          0,
          'error',
          null,
          null,
          null,
        );
        return info.tide.retainedScene;
      },
      close: () => sync.dispose(),
      reject: () => {
        accepted = false;
      },
    };
  };
  const a = view(),
    b = view();
  const check = () => {
    assert.equal(a.draw(), false);
    assert.equal(b.draw(), false);
    assert.equal(a.draw(), true);
    assert.equal(b.draw(), true);
  };
  check();
  material.color.r = 0.25;
  check();
  geometry.deleteAttribute('uv');
  check();
  material.dispose();
  check();
  a.close();
  assert.equal(typeof descriptor().get, 'function');
  material.color.g = 0.75;
  assert.equal(b.draw(), false);
  b.reject();
  b.draw();
  assert.deepEqual(descriptor(), { ...original, value: 0.25 });
  b.close();
  assert.equal(material._listeners.dispose.length, 0);
  assert.equal(geometry._listeners.dispose.length, 0);
});

test('autonomous streams retain control of their state only while the binding is valid', () => {
  const scene = new T.Scene(),
    sync = new SceneSync(),
    camera = new T.PerspectiveCamera();
  const info = { render: { frame: 0 }, warnings: [] };
  const mesh = new T.InstancedMesh(new T.BoxGeometry(), new T.MeshBasicMaterial(), 2);
  mesh.frustumCulled = false;
  scene.add(mesh);
  const backend = {
    createTransformTree: nativeTree,
    upload() {},
    remove() {},
    render: () => true,
    sync_regions: () => assert.fail('must never use the region path'),
    instances: () => 2,
    draws: () => 1,
    dispatches: () => 0,
    path: () => 'test',
    adapter: () => 'test',
  };
  let submissions = 0;
  const bind = () => {
    const state = {};
    return (mesh[owner] = {
      kind: 'autonomous',
      matrix: mesh.instanceMatrix,
      array: mesh.instanceMatrix.array,
      count: 2,
      version: 0,
      revision: 0,
      world: {
        submit(host, batch, slot, counters, matrix) {
          assert.equal(host, backend);
          assert.equal(batch.objects[0], mesh);
          assert.equal(slot, batch.slot);
          assert.equal(matrix.length, 16);
          counters.boundBatches++;
          counters.boundInstances += 2;
          submissions++;
          if (batch.state === state) return 0;
          batch.state = state;
          return 32;
        },
      },
    });
  };
  const draw = () => {
    sync.draw(
      backend,
      scene,
      camera,
      60,
      48,
      0,
      info,
      {},
      false,
      null,
      0,
      'error',
      null,
      null,
      null,
    );
    assert.equal(info.tide.boundBatches, 1);
    assert.equal(info.tide.boundInstances, 2);
    assert.equal(info.tide.regionBatches, 0);
    return info.tide.instanceBytes;
  };
  const first = bind();
  assert.equal(draw(), 32);
  first.revision++;
  assert.equal(draw(), 0);
  assert.equal(info.tide.retainedScene, true);
  bind();
  assert.equal(draw(), 32);
  assert.equal(info.tide.retainedScene, false);
  assert.equal(draw(), 0);
  mesh.count = 1;
  assert.throws(draw, /count/);
  mesh.count = 2;
  mesh.frustumCulled = true;
  assert.throws(draw, /owns/);
  mesh.frustumCulled = false;
  mesh.setColorAt(0, new T.Color());
  assert.throws(draw, /owns/);
  mesh.instanceColor = null;
  mesh.instanceMatrix.needsUpdate = true;
  assert.throws(draw, /owns/);
  assert.equal(submissions, 4);
});
