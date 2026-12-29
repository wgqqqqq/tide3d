import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import * as T from '../../target/tide3d-three/index.js';

const hooks = registerHooks({
  resolve(name, context, next) {
    return name === '@tide3d/three'
      ? {
          url: new URL('../../target/tide3d-three/index.js', import.meta.url).href,
          shortCircuit: true,
        }
      : next(name, context);
  },
});
const { StudioLighting, ParticleEmitter, ColorGrade, Game, GamePanel } = await import('./index.js');
hooks.deregister();
const disposed = (...objects) => {
  const events = objects.map(() => 0);
  objects.forEach((object, i) => object.addEventListener('dispose', () => events[i]++));
  return events;
};

test('studio shadows, probe toggling and borrowed texture ownership', () => {
  const scene = new T.Scene();
  const map = (scene.environment = new T.Texture());
  scene.environmentIntensity = 2;
  const external = new T.DataTexture(new Uint8Array(8), 2, 1);
  external.mapping = T.EquirectangularReflectionMapping;
  const counts = disposed(map, external);
  const center = new T.Vector3(2, 3, 4);
  const rig = new StudioLighting(scene, {
    environment: external,
    radius: 5,
    center,
    shadows: false,
  });
  assert.equal(scene.environment, external);
  assert.deepEqual(rig.sun.target.position, center);
  assert.ok(Math.abs(rig.sun.position.distanceTo(center) - 10) < 1e-5);
  assert.equal(rig.sun.castShadow, false);
  assert.equal(rig.sun.shadow.camera.left, -5);
  rig.environmentEnabled = false;
  assert.equal(scene.environment, null);
  rig.environmentEnabled = true;
  assert.equal(scene.environment, external);
  rig.dispose();
  rig.dispose();
  assert.equal(scene.environment, map);
  assert.equal(scene.environmentIntensity, 2);
  assert.equal(scene.children.length, 0);
  assert.deepEqual(counts, [0, 0]);
  assert.throws(() => {
    rig.environmentEnabled = false;
  }, /disposed/);
});

test('a failed level restores the previous rig, a successful switch releases it once', () => {
  const scene = new T.Scene();
  const { levels } = new Game({ scene, camera: new T.PerspectiveCamera() });
  levels.add('hall', (level) => {
    level.own(new StudioLighting(scene));
  });
  levels.add('fail', (level) => {
    level.own(new StudioLighting(scene));
    throw Error('rollback');
  });
  levels.go('hall');
  const first = scene.environment;
  const events = disposed(first);
  assert.throws(() => levels.go('fail'), /rollback/);
  assert.equal(scene.environment, first);
  assert.equal(events[0], 0);
  levels.go('hall');
  assert.equal(events[0], 1);
  assert.notEqual(scene.environment, first);
  assert.equal(scene.getObjectsByProperty('isDirectionalLight', true).length, 1);
  const next = disposed(scene.environment);
  levels.clear();
  assert.equal(scene.children.length, 0);
  assert.equal(scene.environment, null);
  assert.deepEqual(next, [1]);
});

test('a burst is bounded, moves in root space, and compacts live instances on expiry', () => {
  const root = new T.Group();
  const fx = new ParticleEmitter(root, {
    capacity: 4,
    lifetime: 1,
    lift: 1,
    speed: 0,
    gravity: -2,
  });
  const events = disposed(fx.mesh, fx.mesh.geometry, fx.mesh.material);
  const array = fx.mesh.instanceMatrix.array;
  assert.equal(fx.burst(new T.Vector3(4, 0, 2), 3), 3);
  fx.update(0.5);
  assert.deepEqual([...array.slice(12, 15)], [4, 0.25, 2]);
  fx.position.set(7, 0, 0);
  assert.equal(fx.burst(), 1);
  assert.equal(fx.burst(), 0);
  fx.update(0.5);
  assert.equal(fx.count, 1);
  assert.deepEqual([...array.slice(12, 15)], [7, 0.25, 0]);
  fx.update(0.5);
  assert.equal(fx.count, 0);
  assert.equal(fx.mesh.visible, false);
  fx.burst();
  assert.equal(fx.mesh.instanceMatrix.array, array);
  fx.dispose();
  fx.dispose();
  assert.equal(root.children.length, 0);
  assert.deepEqual(events, [1, 1, 1]);
  assert.throws(() => fx.burst(), /disposed/);
  assert.throws(() => fx.update(0.5), /disposed/);
});

test('continuous emission uses fractional credits, deterministic seeds and no backlog', () => {
  const root = new T.Group();
  const emit = () => new ParticleEmitter(root, { rate: 2.5, seed: 14, lifetime: 2, capacity: 3 });
  const a = emit(),
    b = emit();
  for (const fx of [a, b]) {
    for (let i = 0; i < 4; i++) fx.update(0.25);
    assert.equal(fx.count, 2);
    fx.update(0.75);
    assert.equal(fx.count, 3);
  }
  assert.deepEqual(a.mesh.instanceMatrix.array, b.mesh.instanceMatrix.array);
  a.rate = 0;
  a.update(2);
  assert.equal(a.count, 0);
  a.clear();
  a.rate = 1;
  a.update(0.5);
  assert.equal(a.count, 0);
  a.dispose();
  b.dispose();
});

test('invalid configuration does not attach or mutate scene nodes', () => {
  const scene = new T.Scene();
  assert.throws(() => new StudioLighting(scene, { radius: 0 }), /radius/);
  assert.throws(
    () => new StudioLighting(scene, { environment: new T.Texture() }),
    /equirectangular/,
  );
  assert.throws(() => new ParticleEmitter(scene, { capacity: 0 }), /capacity/);
  assert.throws(() => new ParticleEmitter(scene, { lifetime: NaN }), /lifetime/);
  assert.throws(() => new ParticleEmitter(scene, { rate: -1 }), /rate/);
  assert.throws(() => new ColorGrade({ vignette: 2 }), /vignette/);
  assert.equal(scene.children.length, 0);
});

test('the opt-in grade captures the HUD, resizes, restores the surface on error and disposes', () => {
  const scene = new T.Scene(),
    camera = new T.PerspectiveCamera();
  let target = null,
    width = 320,
    fail = false;
  const draws = [];
  const renderer = {
    overlayRoot: new T.Scene(),
    getRenderTarget: () => target,
    setRenderTarget(value) {
      target = value;
    },
    getDrawingBufferSize(size) {
      return size.set(width, 180);
    },
    render(root) {
      draws.push({ target, mesh: root.children[0], overlay: this.overlayRoot.children[0] });
      if (fail) throw Error('submit');
    },
  };
  const game = new Game({ scene, camera, renderer });
  const hud = new GamePanel(40, 32);
  const remove = game.ui.mount(hud, { x: 0, y: 0, width: 0.5, height: 0.5 });
  const grade = (game.postProcess = new ColorGrade({ saturation: 0 }));
  game.render();
  assert.equal(draws.length, 2);
  const [world, screen] = draws;
  assert.equal(world.target.width, 320);
  assert.ok(world.mesh.isMesh);
  assert.equal(world.overlay, undefined);
  assert.equal(screen.target, null);
  assert.equal(screen.mesh.material.uniforms.imageMap.value, world.target.texture);
  assert.equal(screen.mesh.material.uniforms.saturation.value, 0);
  assert.equal(scene.children.length, 0);
  width = 640;
  game.render();
  assert.equal(world.target.width, 640);
  fail = true;
  assert.throws(() => game.render(), /submit/);
  assert.equal(scene.children.length, 0);
  assert.equal(target, null);
  fail = false;
  const drops = disposed(world.target, screen.mesh.geometry, screen.mesh.material);
  grade.dispose();
  grade.dispose();
  assert.deepEqual(drops, [1, 1, 1]);
  game.render();
  assert.equal(draws.at(-1).overlay, world.mesh);
  assert.equal(draws.at(-1).mesh, undefined);
  assert.equal(renderer.overlayRoot.children.length, 0);
  remove();
  hud.dispose();
});
