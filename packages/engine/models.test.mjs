import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import * as T from '../../target/tide3d-three/index.js';

const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier !== '@tide3d/three') return next(specifier, context);
    return {
      shortCircuit: true,
      url: new URL('../../target/tide3d-three/index.js', import.meta.url).href,
    };
  },
});
const { Models } = await import('./models.js');
hooks.deregister();

test('model clip switches, stop, disposal and resource ownership', async (t) => {
  const ticks = new Set();
  const models = new Models({
    onTick(fn) {
      ticks.add(fn);
      return () => ticks.delete(fn);
    },
  });
  const advance = (n) => {
    for (let i = 0; i < n; i++) ticks.forEach((fn) => fn({ delta: 1 / 60 }));
  };
  const scene = new T.Group();
  const clip = (name, end) =>
    new T.AnimationClip(name, 1, [new T.NumberKeyframeTrack('.position[x]', [0, 1], [0, end])]);
  const imported = new T.Mesh();
  const external = new T.Mesh();
  scene.add(imported, imported.clone());
  const original = globalThis.__tideHost;
  t.after(() => {
    globalThis.__tideHost = original;
  });
  globalThis.__tideHost = {
    parseGLB(bytes) {
      assert.equal(bytes.byteLength, 12);
      return { scene, animations: [clip('run', 6), clip('idle', -6)] };
    },
  };
  const storage = new Uint8Array(20);
  storage.set([0x67, 0x6c, 0x54, 0x46], 2);
  await assert.rejects(models.load('bad'), /GLB bytes/);
  await assert.rejects(models.load(storage), /GLB file/);
  const hero = await models.load(storage.subarray(2, 14));
  scene.add(external);
  new T.Group().add(hero.scene);
  let releases = 0;
  imported.geometry.addEventListener('dispose', () => releases++);
  external.geometry.addEventListener('dispose', () => assert.fail('Unexpected external disposal'));
  assert.throws(() => hero.play('lost'), /Unknown animation/);
  for (let i = 0; i < 30; i++) {
    hero.play('run');
    advance(1);
  }
  assert.equal(ticks.size, 1);
  assert.ok(Math.abs(scene.position.x - 3) < 1e-5);
  hero.play('idle');
  advance(15);
  assert.equal(hero.current, 'idle');
  assert.ok(Math.abs(scene.position.x + 1.5) < 1e-5);
  hero.stop();
  assert.equal(ticks.size, 0);
  assert.equal(hero.current, undefined);
  assert.equal(scene.position.x, 0);
  hero.play('run').play('idle', { fade: 0 });
  hero.dispose();
  hero.dispose();
  assert.equal(releases, 1);
  assert.equal(scene.parent, null);
  assert.equal(ticks.size, 0);
  assert.throws(() => hero.play('idle'), /disposed/);
});
