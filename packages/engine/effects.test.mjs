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
const {
  PlanarReflection,
  StudioLighting,
  ParticleEmitter,
  ColorGrade,
  SkyDome,
  Bloom,
  Game, levels: levelsSystem, physics: physicsSystem, ui: uiSystem,
  GamePanel,
} = await import('./index.js');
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
  const { levels } = new Game({ systems: [levelsSystem, physicsSystem, uiSystem], scene, camera: new T.PerspectiveCamera() });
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
  const game = new Game({ systems: [levelsSystem, physicsSystem, uiSystem], scene, camera, renderer });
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
  assert.equal(screen.mesh.material.uniforms.displayExposure.value, -1);
  renderer.toneMapping = T.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.25;
  assert.equal(scene.children.length, 0);
  width = 640;
  game.render();
  assert.equal(world.target.width, 640);
  assert.equal(screen.mesh.material.uniforms.displayExposure.value, 1.25);
  assert.equal(screen.mesh.material.uniforms.toScreen.value, 1);
  const output = new T.WebGLRenderTarget(64, 32);
  target = output;
  game.render();
  assert.equal(target, output);
  assert.equal(screen.mesh.material.uniforms.toScreen.value, 0);
  target = null;
  output.dispose();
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

test('sky follows parented cameras, changes palette in place and owns its texture', () => {
  const scene = new T.Scene(),
    parent = new T.Group(),
    camera = new T.PerspectiveCamera(50, 1, 0.1, 60);
  parent.position.set(7, 0, 1);
  parent.add(camera);
  camera.position.set(0, 1, 3);
  const sky = new SkyDome(scene, camera);
  assert.deepEqual(sky.mesh.position.toArray(), [7, 1, 4]);
  const m = sky.mesh.material;
  assert.equal(m.fog, false);
  assert.equal(m.side, T.BackSide);
  const map = m.map;
  const before = map.version;
  sky.setColors(0x123456, 0xffcc99, 0x112233);
  assert.equal(map, m.map);
  assert.equal(map.version, before + 1);
  assert.deepEqual(Array.from(map.image.data.slice(-4)), [18, 52, 86, 255]);
  assert.deepEqual(Array.from(map.image.data.slice(0, 4)), [17, 34, 51, 255]);
  camera.position.x = 3;
  camera.far = 100;
  sky.update(camera);
  assert.equal(sky.mesh.position.x, 10);
  assert.equal(sky.mesh.scale.x, 95);
  const drops = disposed(map, m, sky.mesh.geometry);
  sky.dispose();
  sky.dispose();
  assert.deepEqual(drops, [1, 1, 1]);
  assert.equal(scene.children.length, 0);
  assert.throws(() => sky.update(camera), /disposed/);
  assert.throws(() => new SkyDome(scene, new T.OrthographicCamera()), /perspective/);
});

test('bloom filters in two directions, preserves UI and recycles its targets', () => {
  assert.throws(() => new Bloom({ radius: 0 }), /radius/);
  assert.throws(() => new Bloom({ threshold: -1 }), /threshold/);
  assert.throws(() => new Bloom({ strength: NaN }), /strength/);
  const scene = new T.Scene(),
    camera = new T.PerspectiveCamera();
  let target = null,
    width = 641,
    height = 359,
    fail;
  const draws = [];
  const renderer = {
    overlayRoot: new T.Scene(),
    getRenderTarget() {
      return target;
    },
    setRenderTarget(t) {
      target = t;
    },
    getDrawingBufferSize(s) {
      return s.set(width, height);
    },
    render(root) {
      draws.push({ target, children: [...root.children] });
      if (draws.length === fail) throw Error('GPU failure');
    },
  };
  const game = new Game({ systems: [levelsSystem, physicsSystem, uiSystem], scene, camera, renderer });
  const panel = new GamePanel(96, 64);
  const off = game.ui.mount(panel, { x: 0.2, y: 0.2, width: 0.5, height: 0.5 });
  const bloom = (game.postProcess = new Bloom());
  game.render();
  const [world, bright, x, y, end] = draws;
  assert.equal(draws.length, 5);
  assert.equal(world.target.texture.type, T.HalfFloatType);
  assert.equal(world.target.depthBuffer, true);
  assert.equal(world.children.length, 0);
  assert.equal(bright.target.depthBuffer, false);
  assert.equal(bright.target.width, 161);
  assert.equal(bright.target.height, 90);
  assert.notEqual(x.target, y.target);
  assert.equal(bright.target, y.target);
  assert.equal(end.target, null);
  const uniforms = (pass) => pass.children[0].material.uniforms;
  assert.equal(uniforms(bright).imageMap.value, world.target.texture);
  assert.equal(uniforms(x).imageMap.value, bright.target.texture);
  assert.equal(uniforms(y).imageMap.value, x.target.texture);
  assert.equal(uniforms(x).axis.value.y, 0);
  assert.equal(uniforms(y).axis.value.x, 0);
  assert.equal(uniforms(end).imageMap.value, world.target.texture);
  assert.equal(uniforms(end).bloomMap.value, y.target.texture);
  assert.equal(uniforms(end).displayExposure.value, -1);
  renderer.toneMapping = T.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0;
  assert.equal(end.children.length, 2);
  assert.equal(end.children[1].parent, null);
  width = 1280;
  height = 720;
  bloom.strength = 2;
  bloom.threshold = 0.55;
  bloom.radius = 1.5;
  game.render();
  assert.equal(draws[5].target, world.target);
  assert.equal(bright.target.width, 320);
  assert.equal(uniforms(x).axis.value.x, 1 / 320);
  assert.equal(uniforms(x).sigma.value, 2.7);
  assert.equal(uniforms(bright).threshold.value, 0.55);
  assert.equal(uniforms(end).strength.value, 2);
  assert.equal(uniforms(end).displayExposure.value, 0);
  renderer.toneMappingExposure = 1.45;
  game.render();
  assert.equal(uniforms(end).displayExposure.value, 1.45);
  assert.equal(uniforms(bright).displayExposure, undefined);
  renderer.toneMapping = T.NoToneMapping;
  game.render();
  assert.equal(uniforms(end).displayExposure.value, -1);
  fail = draws.length + 3;
  assert.throws(() => game.render(), /GPU failure/);
  assert.equal(target, null);
  assert.equal(end.children[1].parent, null);
  const drops = disposed(
    world.target,
    bright.target,
    x.target,
    bright.children[0].geometry,
    ...[bright, x, y, end].map((pass) => pass.children[0].material),
  );
  bloom.dispose();
  bloom.dispose();
  assert.ok(drops.every((n) => n === 1));
  game.render();
  assert.equal(draws.at(-1).target, null);
  off();
  panel.dispose();
});

test('planar reflection clips a reflected camera and always restores the scene, target and shadows', () => {
  const scene = new T.Scene(),
    camera = new T.PerspectiveCamera(45, 2, 0.1, 150);
  camera.position.set(0, 5, 6);
  camera.lookAt(0, 0, 0);
  const object = new T.Mesh(new T.BoxGeometry(), new T.MeshStandardMaterial());
  const original = object.material;
  const bg = (scene.background = new T.Color(0x222222));
  const fog = (scene.fog = new T.Fog(0, 0, 70));
  scene.add(object);
  const mirror = new PlanarReflection({ width: 20, depth: 30, center: [0, 1, 0] });
  assert.throws(() => (mirror.strength = 2), RangeError);
  mirror.strength = 0.27;
  let target = null,
    throws = true;
  const calls = [];
  const renderer = {
    shadowMap: { enabled: true },
    getDrawingBufferSize: (v) => v.set(601, 300),
    getRenderTarget: () => target,
    setRenderTarget: (t) => (target = t),
    render(s, c) {
      calls.push({ s, c, target });
      if (!this.shadowMap.enabled) {
        assert.equal(scene.children.length, 2);
        assert.notEqual(object.material, original);
        if (throws) throw Error('mask');
      }
    },
  };
  assert.throws(() => mirror.render(renderer, scene, camera), /mask/);
  assert.equal(target, null);
  assert.equal(renderer.shadowMap.enabled, true);
  assert.equal(scene.fog, fog);
  assert.equal(scene.background, bg);
  assert.deepEqual(scene.children, [object]);
  assert.equal(object.material, original);
  const counts = disposed(...calls.map((o) => o.target));
  throws = false;
  calls.length = 0;
  mirror.render(renderer, scene, camera);
  assert.equal(calls[0].c.position.y, -3);
  assert.equal(calls[0].target.width, 301);
  assert.equal(calls[1].c, camera);
  assert.equal(calls[2].target.width, 601);
  assert.equal(calls[3].s, mirror.overlayRoot);
  assert.equal(calls[3].target, null);
  assert.equal(mirror.strength, 0.27);
  camera.position.y = 0;
  calls.length = 0;
  mirror.render(renderer, scene, camera);
  assert.deepEqual(calls, [{ s: scene, c: camera, target: null }]);
  mirror.dispose();
  mirror.dispose();
  assert.deepEqual(counts, [1, 1, 1]);
  assert.throws(() => mirror.render(renderer, scene, camera), /disposed/);
});

test('particle batches preserve public instance storage and respect custom matrix writers', () => {
  const old = globalThis.__tideHost;
  const fx = new ParticleEmitter(new T.Group(), { capacity: 20, lifetime: 1 });
  try {
    fx.burst(new T.Vector3(), 12);
    const matrix = fx.mesh.instanceMatrix, array = matrix.array, version = matrix.version;
    const untouched = array.slice(10 * 16);
    let calls = 0;
    globalThis.__tideHost = {
      stepParticles(rows, dt) {
        assert.equal(dt, 0.1);
        assert.equal(rows.length, 12 * 7);
        calls++;
        return { count: 9, state: rows.slice(), matrices: new Float32Array(16 * 10).fill(3) };
      },
    };
    fx.update(0.1);
    assert.equal(calls, 1);
    assert.equal(fx.count, 9);
    assert.equal(fx.mesh.instanceMatrix, matrix);
    assert.equal(matrix.array, array);
    assert.equal(matrix.version, version + 1);
    assert.ok(array.subarray(0, 160).every((v) => v === 3));
    assert.deepEqual(array.subarray(160), untouched);
    let writes = 0;
    const write = fx.mesh.setMatrixAt;
    fx.mesh.setMatrixAt = function (index, value) {
      writes++;
      write.call(this, index, value);
    };
    fx.update(0.1);
    assert.equal(writes, 9);
    assert.equal(calls, 1);
  } finally {
    fx.dispose();
    if (old === undefined) delete globalThis.__tideHost;
    else globalThis.__tideHost = old;
  }
});
