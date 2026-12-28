// CPU only. Rust runs each layout in a fresh QuickJS runtime, forcing a cycle
// collection outside the timed work before each retained-heap snapshot.
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { nativeTreeCore } from './tree-core.mjs';

function probe(T, Sync) {
  let root, sync, retained;
  const step = () => sync.update(__native, root);
  globalThis.heapProbe = {
    create() {
      root = new T.Scene();
      sync = new Sync();
      const parent = new T.Group();
      root.add(parent);
      for (let i = 0; i < 4096; i++) {
        const item = new T.Object3D();
        item.position.set(i, 1, -2);
        if (i % 2) item.rotation.set(0, i / 100, 1);
        parent.add(item);
      }
      const leaf = parent.children[4];
      return (
        leaf.position.constructor === T.Vector3 &&
        leaf.quaternion.constructor === T.Quaternion &&
        Object.keys(leaf.position).join() === 'x,y,z' &&
        Object.keys(leaf.quaternion).join() === 'isQuaternion,_x,_y,_z,_w,_onChangeCallback' &&
        !Object.keys(leaf).includes('normalMatrix') &&
        JSON.stringify(leaf.position) === '{"x":4,"y":1,"z":-2}' &&
        leaf.scale.equals(new T.Vector3(1, 1, 1)) &&
        leaf.quaternion.equals(new T.Quaternion())
      );
    },
    bind() {
      return step().matrixScanned === 4098 && step().matrixScanned === 0;
    },
    edit() {
      const parent = root.children[0];
      const leaf = parent.children[4];
      const old = leaf.position;
      for (let i = 0; i < 100; i++) {
        leaf.position.x = -i;
        leaf.scale.setScalar(1.5 + i);
        leaf.quaternion.setFromAxisAngle(leaf.up, i / 10);
        const change = step();
        if (change.matrixScanned !== 1 || change.matrixUpdates !== 1) return false;
      }
      root.add(leaf);
      parent.position.x = 87;
      step();
      const expected = leaf.matrixWorld.clone();
      root.updateMatrixWorld();
      return (
        leaf.position === old &&
        expected.equals(leaf.matrixWorld) &&
        leaf.matrixWorld.elements[12] === -99 &&
        parent.children[0].matrixWorld.elements[12] === 87
      );
    },
    read() {
      const frozen = Object.freeze(new T.Object3D());
      if (!(frozen.normalMatrix instanceof T.Matrix3)) return false;
      const distinct = new Set();
      root.traverse((item) => {
        const view = item.modelViewMatrix;
        const normal = item.normalMatrix;
        view.elements[0] = item.id;
        normal.elements[1] = item.id;
        if (
          view === item.modelViewMatrix &&
          normal === item.normalMatrix &&
          view.isMatrix4 && normal.isMatrix3 &&
          !Reflect.set(item, 'normalMatrix', null) &&
          !Reflect.set(item, 'modelViewMatrix', null)
        ) {
          distinct.add(view);
          distinct.add(normal);
        }
      });
      return distinct.size === 4098 * 2;
    },
    release() {
      retained = root.children[1].position;
      root.remove(root.children[1]);
      root = sync = null;
      return retained.x === -99;
    },
  };
}

const mode = process.argv[2];
assert(['reference', 'shared', 'deferred'].includes(mode));
const core = process.env.THREE_DIR
  ? resolve(process.env.THREE_DIR, 'build/three.core.js')
  : resolve('target/tide3d-three/three.core.js');
const source = nativeTreeCore(await readFile(core, 'utf8'), {
  sharedFields: mode !== 'reference',
  lazyMatrices: mode === 'deferred',
});
const result = await build({
  stdin: {
    resolveDir: resolve('packages/three'),
    contents: `
      import * as T from './three.core.js';
      import {TransformSync} from './tree.js';
      (${probe})(T, TransformSync);`,
  },
  bundle: true,
  format: 'iife',
  write: false,
  plugins: [{
    name: 'heap-layout',
    setup(api) {
      api.onResolve({ filter: /^\.\/three\.core\.js$/ }, () => ({ path: core }));
      api.onLoad({ filter: /three\.core\.js$/ }, () => ({ contents: source }));
    },
  }],
});
process.stdout.write(result.outputFiles[0].contents);
