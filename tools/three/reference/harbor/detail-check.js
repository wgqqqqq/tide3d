// Independent reference for the local transforms, culling spheres and
// lifetime of the static details. Keep the straightforward Object3D path.
import * as T from '@tide3d/three';
import { detailKit, finishBuilding } from '../../../../examples/tide-harbor/details.ts';
import { buildHarborCityBuildings, BLOCK_SIZE } from '../../../../examples/tide-harbor/world.ts';

globalThis.harborDetails = (assert) => {
  const lots = buildHarborCityBuildings();
  const cells = Map.groupBy(
    lots,
    ({ x, z }) => Math.floor(x / BLOCK_SIZE) + ',' + Math.floor(z / BLOCK_SIZE),
  );
  assert.equal(lots.length, 380);
  assert.equal(cells.size, 16);
  let checked = 0,
    groups = 0;
  const pose = new T.Object3D();
  const tint = new T.Color();
  const local = new T.Matrix4();
  for (const black of [undefined, new T.MeshBasicMaterial()]) {
    const owned = [];
    const paint = detailKit(
      {
        own(x) {
          owned.push(x);
          return x;
        },
      },
      black,
    );
    for (const cell of [...cells.values(), []]) {
      const group = new T.Group();
      const rows = { frame: [], paving: [], lights: [], glass: [] };
      const record = Object.fromEntries(
        Object.keys(rows).map((k) => [k, (...v) => rows[k].push(v)]),
      );
      const batch = paint(group);
      for (const painter of [record, batch]) {
        for (const b of cell) finishBuilding(painter, b);
        // New dimensions and colors, arbitrary angles, repeated shapes with
        // different translations. Matrix zero signs are checked as well.
        if (!cell.length)
          for (let i = 0; i < 333; i++) {
            const k = i % 64;
            painter.paving(
              i * 1782,
              i * 1.4,
              i % 12,
              -i * 2.2,
              1 + (k % 13),
              0.6403,
              0.121,
              k * 1.787 - 10,
            );
          }
      }
      const handle = batch.build();
      const sets = Object.values(rows).filter((a) => a.length);
      if (cell.length) {
        assert.ok(rows.frame.length >= cell.length * 8);
        assert.ok(rows.lights.length >= cell.length * 3);
        assert.ok(rows.glass.length >= cell.length * 12);
      } else assert.equal(rows.paving.length, 333);
      assert.equal(group.children.length, sets.length);
      let disposed = 0;
      for (const [i, m] of group.children.entries()) {
        assert.equal(m.count, sets[i].length);
        assert.equal(m.instanceColor === null, !!black);
        assert.ok(m.boundingSphere);
        const initial = m.boundingSphere.clone();
        m.computeBoundingSphere();
        assert.ok(initial.equals(m.boundingSphere), 'Different culling bounds');
        for (const [j, [color, x, y, z, w, h, d = 1, yaw = 0]] of sets[i].entries()) {
          pose.position.set(x, y, z);
          pose.scale.set(w, h, d);
          pose.rotation.y = yaw;
          pose.updateMatrix();
          m.getMatrixAt(j, local);
          assert.deepEqual(local.elements, pose.matrix.elements.map(Math.fround));
          if (!black) {
            m.getColorAt(j, tint);
            assert.deepEqual(tint.toArray(), new T.Color(color).toArray().map(Math.fround));
          }
          checked++;
        }
        m.addEventListener('dispose', () => disposed++);
        groups++;
      }
      handle.dispose();
      assert.equal(disposed, sets.length);
    }
    for (const resource of owned) resource.dispose();
    black?.dispose();
  }
  return { checked, groups };
};
