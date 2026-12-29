import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import * as T from '../../target/tide3d-three/index.js';

const hook = registerHooks({
  resolve(name, context, next) {
    if (name === '@tide3d/three')
      return {
        url: new URL('../../target/tide3d-three/index.js', import.meta.url).href,
        shortCircuit: true,
      };
    return next(name, context);
  },
});
const { District } = await import('./index.js');
hook.deregister();

test('seeded variation and centered rectangular plots reserve the specified streets', () => {
  const cells = [];
  const district = new District(81);
  district.blocks({ columns: 2, rows: 3, size: 18, street: 5 }, (...args) => cells.push(args));
  assert.deepEqual(cells, [
    [-9, -18, 13, 0, 0],
    [9, -18, 13, 1, 0],
    [-9, 0, 13, 0, 1],
    [9, 0, 13, 1, 1],
    [-9, 18, 13, 0, 2],
    [9, 18, 13, 1, 2],
  ]);
  const sequence = (d) => Array.from({ length: 20 }, () => d.random());
  const values = sequence(district);
  assert.ok(values.every((v) => v >= 0 && v < 1));
  assert.deepEqual(values, sequence(new District(81)));
  assert.notDeepEqual(values, sequence(new District(82)));
  assert.throws(() => new District(0.5), TypeError);
  const grid = { columns: 1, rows: 2, size: 12, street: 2 };
  for (const invalid of [
    { columns: 0 },
    { rows: 1.5 },
    { size: Infinity },
    { street: 12 },
    { street: -1 },
  ])
    assert.throws(() => district.blocks({ ...grid, ...invalid }, assert.fail), RangeError);
});

test('stamp copies matrices and groups by geometry identity, including vertex colors', () => {
  const d = new District();
  const a = new T.BoxGeometry(),
    b = a.clone();
  b.setAttribute(
    'color',
    new T.BufferAttribute(new Float32Array(b.attributes.position.count * 3), 3),
  );
  const m = new T.Matrix4();
  d.stamp(a, m, 0xffffff);
  d.stamp(b, m, 0x0000ff);
  d.stamp(a, m.setPosition(9, 5, 4), 0xff0000);
  m.identity();
  const scene = new T.Scene();
  const group = d.build(scene);
  assert.equal(group.parent, scene);
  assert.equal(group.children.length, 2);
  const [boxes, shaded] = group.children;
  assert.equal(boxes.count, 2);
  assert.equal(shaded.count, 1);
  assert.equal(boxes.material.vertexColors, false);
  assert.equal(shaded.material.vertexColors, true);
  boxes.getMatrixAt(0, m);
  assert.deepEqual(m, new T.Matrix4());
  boxes.getMatrixAt(1, m);
  assert.deepEqual(m, new T.Matrix4().setPosition(9, 5, 4));
  assert.throws(() => d.stamp(a, m, 0), /already built/);
  assert.throws(() => d.build(scene), /already built/);
});

test('two palettes only dirty colors and dispose leaves shared geometry alive', () => {
  const d = new District(),
    scene = new T.Scene(),
    g = new T.BoxGeometry();
  const m = new T.Matrix4();
  d.night(true);
  d.stamp(g, m, 0xff0000, 0x00ff00);
  d.stamp(g, m, 0x0000ff);
  const [mesh] = d.build(scene).children;
  const colors = mesh.instanceColor;
  const colorVersion = colors.version,
    matrixVersion = mesh.instanceMatrix.version;
  assert.deepEqual(Array.from(colors.array), [0, 1, 0, 0, 0, 1]);
  d.night(true);
  assert.equal(colors.version, colorVersion);
  d.night(false);
  assert.deepEqual(Array.from(colors.array), [1, 0, 0, 0, 0, 1]);
  assert.equal(colors.version, colorVersion + 1);
  assert.equal(mesh.instanceMatrix.version, matrixVersion);
  const freed = [];
  for (const entry of [mesh, mesh.material, g])
    entry.addEventListener('dispose', () => freed.push(entry));
  d.dispose();
  d.dispose();
  assert.deepEqual(freed, [mesh, mesh.material]);
  assert.equal(scene.children.length, 0);
});
