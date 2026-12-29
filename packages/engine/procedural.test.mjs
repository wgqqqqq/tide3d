import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import * as T from '../../target/tide3d-three/index.js';
const hook = registerHooks({
  resolve(name, context, next) {
    if (name !== '@tide3d/three') return next(name, context);
    return {
      url: new URL('../../target/tide3d-three/index.js', import.meta.url).href,
      shortCircuit: true,
    };
  },
});
const { ProceduralWorld } = await import('./procedural.js');
hook.deregister();

test('terrain heights match both triangles and displaced patch edges', () => {
  const root = new T.Group();
  const world = new ProceduralWorld(root, { seed: 0 });
  const land = world.terrain({ center: [10, 3, -16], size: [8, 4], height: 5, segments: 4 });
  const p = land.mesh.geometry.attributes.position;
  assert.equal(land.heightAt(6, -18), 3 + p.getY(0));
  assert.equal(land.heightAt(14, -14), 3 + p.getY(24));
  root.updateMatrixWorld();
  const ray = new T.Raycaster();
  for (const [x, z] of [
    [6.45, -17.85],
    [7.92, -17.2],
    [11.2, -15.43],
  ]) {
    ray.set(new T.Vector3(x, 40, z), new T.Vector3(0, -1, 0));
    const hit = ray.intersectObject(land.mesh)[0];
    assert.ok(Math.abs(hit.point.y - land.heightAt(x, z)) < 1e-5);
  }
  assert.throws(() => land.heightAt(14.1, -16), /Outside/);
  const island = world.terrain({ center: [0, -1, 0], island: true });
  assert.equal(island.heightAt(16, 0), -1);
  assert.equal(world.grove(island, { minimumY: 10 }), 0);
  world.dispose();
});

test('seeded terrain, placement and rain restart at an absolute tick', () => {
  const generate = (seed) => {
    const root = new T.Group();
    const world = new ProceduralWorld(root, { seed });
    const land = world.terrain();
    assert.equal(world.grove(land, { count: 5 }), 5);
    assert.equal(world.district(land, { rows: 2, columns: 2 }), 4);
    const rain = world.weather({ count: 16 });
    rain.update(180);
    const stamp = rain.mesh.instanceMatrix.array.slice();
    rain.update(300);
    assert.notDeepEqual(rain.mesh.instanceMatrix.array, stamp);
    rain.update(180, false);
    assert.equal(rain.mesh.visible, false);
    rain.update(180, true);
    assert.deepEqual(rain.mesh.instanceMatrix.array, stamp);
    const output = root.children.map(
      (m) => m.instanceMatrix?.array.slice() ?? m.geometry.attributes.position.array.slice(),
    );
    assert.equal(output.length, 7);
    world.dispose();
    assert.equal(root.children.length, 0);
    assert.throws(() => rain.update(1), /disposed/);
    return output;
  };
  const original = generate(42);
  assert.deepEqual(original, generate(42));
  const changed = generate(89);
  for (let i = 0; i < original.length; i++) assert.notDeepEqual(original[i], changed[i]);
});

test('weather does not replace host lights, resources are released once', () => {
  const root = new T.Group(),
    sun = new T.DirectionalLight();
  root.add(sun);
  const world = new ProceduralWorld(root);
  const terrain = world.terrain();
  world.grove(terrain, { count: 2, style: 'cactus' });
  const dust = world.weather({ type: 'dust', count: 8 });
  dust.update(73);
  assert.ok(dust.mesh.instanceMatrix.array.every(Number.isFinite));
  const resources = root.children
    .slice(1)
    .flatMap((m) => (m.isInstancedMesh ? [m, m.geometry, m.material] : [m.geometry, m.material]));
  let released = 0;
  for (const resource of resources) resource.addEventListener('dispose', () => released++);
  assert.throws(() => new ProceduralWorld(root, { seed: NaN }), /seed/);
  assert.throws(() => world.grove({}, {}), /terrain/);
  assert.throws(() => world.terrain({ size: [1, 0] }), /dimensions/);
  assert.throws(() => world.weather({ count: 8193 }), /8192/);
  assert.throws(() => dust.update(-1), /tick/);
  world.dispose();
  world.dispose();
  assert.equal(released, resources.length);
  assert.deepEqual(root.children, [sun]);
});
