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
        accept = true,
        edits = 0;
      const backend = {
        upload() {},
        remove() {},
        sync: () => 68,
        sync_regions() {
          sends++;
          return mesh.count * 16;
        },
        render: () => accept,
        render_materials: native
          ? (_view, _slots, rows) => {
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
      if (native) assert(edits > 0);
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
