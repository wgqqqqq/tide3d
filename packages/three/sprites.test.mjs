// Compare submitted geometry, transforms and draw state against the r188
// camera-space sprite and point equations independently of GPU screenshots.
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
const { ScreenLayers } = await import('./screen-layers.js');
const texture = () => new T.DataTexture(Uint8Array.of(90, 128, 255, 189), 1, 1);
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-5, a + ' != ' + b);

function fixture() {
  const sync = new SceneSync();
  const scene = new T.Scene();
  const info = { render: { frame: 0 } };
  const batches = new Map();
  let frame;
  const submit = (view, palette) => {
    frame = { view: Array.from(view), palette: Array.from(palette) };
    return true;
  };
  const backend = {
    upload(id, vertices, indices, w, h, rgba, image, flags) {
      batches.set(id, { vertices, indices, image, rgba, flags });
    },
    remove(id) {
      assert.ok(batches.delete(id));
    },
    sync(id, slot, parent, matrix, color) {
      Object.assign(batches.get(id), { slot, matrix: new T.Matrix4().fromArray(matrix), color });
      return matrix.byteLength + color.byteLength;
    },
    render: (w, h, view, palette) => submit(view, palette),
    target_scene: (id, view, palette) => submit(view, palette),
    draws: () => batches.size,
    instances: () => batches.size,
    dispatches: () => 0,
    path: () => 'Direct',
    adapter: () => 'test',
  };
  function draw(camera, target = 0, pixelRatio = 1, displayLayer = false) {
    sync.draw(
      backend,
      scene,
      camera,
      640,
      480,
      0,
      info,
      {},
      false,
      null,
      target,
      'error',
      null,
      null,
      undefined,
      pixelRatio,
      displayLayer,
    );
    return { ...frame, ...info.tide };
  }
  return { backend, scene, batches, draw, sync };
}

test('UV background fills zoomed, off-axis views, retaining source texels and camera ownership', () => {
  const { scene, batches, draw, sync } = fixture();
  const map = texture();
  map.colorSpace = T.SRGBColorSpace;
  map.flipY = true;
  map.offset.set(0.125, 0.25);
  map.repeat.set(0.75, 0.5);
  scene.background = map;
  scene.backgroundIntensity = 0.375;
  const cameras = [
    new T.OrthographicCamera(-7, 5, 4, -5, 0.1, 70),
    new T.PerspectiveCamera(70, 4 / 3, 0.1, 70),
  ];
  for (const camera of cameras) {
    camera.zoom = 1.2;
    camera.setViewOffset(800, 600, 20, 60, 640, 480);
    camera.position.set(3.1, -4, 6);
    camera.lookAt(0.5, 1, 0);
    const state = draw(camera);
    assert.equal(state.textureUploads, Number(camera === cameras[0]));
    assert.equal(state.palette[3] & 64, 64, 'no depth writes');
    assert.equal(state.palette[4] & 6, 6, 'far depth without fog');
    assert.deepEqual(state.palette.slice(0, 3), [0.375, 0.375, 0.375]);
    const [{ vertices, matrix }] = batches.values();
    for (let i = 0; i < vertices.length; i += 8) {
      const projected = new T.Vector3().fromArray(vertices, i).applyMatrix4(matrix).project(camera);
      close(projected.x, vertices[i]);
      close(projected.y, vertices[i + 1]);
      close(vertices[i + 6], projected.x * 0.375 + 0.5);
      close(vertices[i + 7], 0.5 - projected.y * 0.25);
    }
    camera.rotateZ(0.4);
    assert.equal(draw(camera).geometryUploads, 0);
    assert.equal(draw(camera).instanceBytes, 0);
    assert.equal(scene.background, map);
    assert.equal(scene.children.length + camera.children.length, 0);
  }
  map.needsUpdate = true;
  assert.equal(draw(cameras[0]).textureUploads, 1);
  map.dispose();
  assert.equal(batches.size, 0);
  scene.background = new T.Texture();
  assert.equal(draw(cameras[0]).geometryUploads, 0, 'pending image');
  scene.background = new T.Data3DTexture(new Uint8Array(4), 1, 1, 1);
  assert.throws(() => draw(cameras[0]), /TIDE_SKY_UNSUPPORTED/);
  sync.dispose();
});

test('Sprite anchor, scale, rotation and perspective attenuation survive parent and camera roll', () => {
  const { scene, draw, batches, sync } = fixture();
  const group = new T.Group();
  group.rotation.set(0.4, -0.7, 0.9);
  group.scale.set(1.3, 0.6, 1.4);
  const map = texture();
  map.offset.set(-0.5, -0.5);
  map.repeat.set(2, 2);
  const material = new T.SpriteMaterial({ map, rotation: 0.52 });
  const sprite = new T.Sprite(material);
  sprite.position.set(-0.6, 1, 0);
  sprite.scale.set(0.7, 0.6, 1);
  sprite.center.set(0.15, 1);
  group.add(sprite);
  scene.add(group);
  const camera = new T.PerspectiveCamera(65, 4 / 3, 0.1, 100);
  camera.position.set(1, 2, 7);
  camera.lookAt(0, 0, 0);
  camera.rotateZ(0.25);
  for (const attenuate of [true, false]) {
    material.sizeAttenuation = attenuate;
    const state = draw(camera);
    assert.equal(state.sprites, 1);
    assert.equal(state.textureUploads, Number(attenuate));
    assert.equal(state.geometryUploads, Number(attenuate));
    const [{ vertices, matrix }] = batches.values();
    const center = sprite.getWorldPosition(new T.Vector3()).applyMatrix4(camera.matrixWorldInverse);
    const size = new T.Vector3().setFromMatrixScale(sprite.matrixWorld);
    if (!attenuate) size.multiplyScalar(-center.z);
    for (let i = 0; i < vertices.length; i += 8) {
      const uv = new T.Vector2().fromArray(sprite.geometry.attributes.uv.array, (i / 8) * 5 + 3);
      const point = new T.Vector3()
        .fromArray(vertices, i)
        .applyMatrix4(matrix)
        .applyMatrix4(camera.matrixWorldInverse);
      close(vertices[i + 6], uv.x * 2 - 0.5);
      close(vertices[i + 7], uv.y * 2 - 0.5);
      const d = uv
        .sub(sprite.center)
        .multiply(size)
        .rotateAround(new T.Vector2(), material.rotation);
      close(point.x, center.x + d.x);
      close(point.y, center.y + d.y);
      close(point.z, center.z);
    }
    material.rotation += 0.21;
    camera.rotateZ(-0.35);
  }
  assert.equal(group.children[0], sprite);
  assert.equal(sprite.material, material);
  assert.equal(material.isMeshBasicMaterial, undefined);
  material.dispose();
  assert.equal(batches.size, 0);
  sync.dispose();
});

test('shared sprites keep distinct transparent draw keys, additive alpha and camera HUD depth', () => {
  const { scene, draw, batches, sync } = fixture();
  const camera = new T.OrthographicCamera(-5, 5, 4, -4, 0.1, 70);
  camera.position.z = 5;
  const group = new T.Group();
  const map = texture();
  const glow = new T.SpriteMaterial({
    map,
    transparent: true,
    blending: T.AdditiveBlending,
    depthWrite: false,
    opacity: 0.52,
    alphaTest: 0.25,
  });
  const a = new T.Sprite(glow);
  const b = new T.Sprite(glow);
  a.position.z = -1;
  b.position.z = 1;
  b.renderOrder = -2;
  group.add(b, a);
  group.renderOrder = 3;
  const hud = new T.Mesh(
    new T.PlaneGeometry(),
    new T.MeshBasicMaterial({
      map,
      transparent: true,
      depthWrite: false,
      depthTest: false,
    }),
  );
  hud.position.z = -1;
  hud.renderOrder = 100;
  camera.add(hud);
  scene.add(group, camera);
  const state = draw(camera);
  assert.equal(state.sprites, 2);
  assert.equal(state.textureUploads, 1);
  assert.equal(state.textureReuses, 2);
  assert.equal(batches.size, 3);
  for (const [i, object] of [b, a, hud].entries()) {
    const offset = 56 + 6 * i;
    const expected = new T.Vector4()
      .setFromMatrixPosition(object.matrixWorld)
      .applyMatrix4(camera.matrixWorldInverse)
      .applyMatrix4(camera.projectionMatrix);
    assert.deepEqual(state.view.slice(offset, offset + 2), [16777232, i + 1]);
    close(state.view[offset + 2], expected.z);
  }
  assert.deepEqual(state.view.slice(74), [1, 3, -2, b.id, 2, 3, 0, a.id, 3, 0, 100, hud.id, -3]);
  assert.equal(state.palette[3] & 255, 32 | 64);
  assert.equal((state.palette[3] >> 8) & 255, 255 - Math.round(0.52 * 255));
  assert.equal(state.palette[3] >> 16, 64);
  assert.equal(state.palette[4] & 8, 8);
  assert.equal(state.palette[11] & 255, 32 | 64 | 128);
  assert.equal(state.palette[12] & 8, 0);
  group.renderOrder = -4;
  hud.renderOrder = 12;
  const revised = draw(camera, 4);
  const depths = state.view.slice(56, 74).map(Math.fround);
  assert.deepEqual(revised.view.slice(56, 74), depths);
  assert.deepEqual(revised.view.slice(74), [
    -4,
    0,
    1,
    -4,
    -2,
    b.id,
    2,
    -4,
    0,
    a.id,
    3,
    0,
    12,
    hud.id,
    -3,
  ]);
  assert.equal(revised.geometryUploads + revised.instanceBytes + revised.textureUploads, 0);
  const display = draw(camera, 4, 1, true);
  assert.deepEqual(display.view.slice(56, 74), depths);
  assert.deepEqual(display.view.slice(74), revised.view.slice(76), 'omit linear target marker');
  b.layers.set(1);
  group.visible = false;
  assert.equal(draw(camera, 4).sprites, 0);
  group.visible = true;
  assert.equal(draw(camera, 4).sprites, 1);
  map.dispose();
  assert.equal(batches.size, 0);
  sync.dispose();
});

test('manual screen layers blend WebGL display values and encode WebGPU only once', () => {
  const camera = new T.OrthographicCamera();
  const canvas = { width: 640, height: 480 };
  const clear = new T.Color(0x2e658c);
  const original = clear.clone();
  const scissor = new T.Vector4(5, 10, 100, 30);
  for (const display of [true, false]) {
    const layers = new ScreenLayers(display);
    const world = layers.next(canvas, camera, null, 2);
    assert.equal(world.texture.type, display ? T.UnsignedByteType : T.HalfFloatType);
    assert.equal(world.texture.colorSpace, T.NoColorSpace);
    assert.throws(() => layers.next(canvas, camera, scissor, 2), /clearDepth/);
    layers.clearDepth();
    const hud = layers.next(canvas, camera, scissor, 2);
    let material;
    const passes = {
      draw(target, scene) {
        assert.equal(target, null);
        material = scene.children[0].material;
      },
    };
    layers.resolve(passes, canvas, clear);
    assert.equal(material.uniforms.layer0.value, world.texture);
    assert.equal(material.uniforms.layer1.value, hud.texture);
    assert.deepEqual(material.uniforms.bounds1.value.toArray(), [10, 20, 200, 60]);
    assert.equal(material.fragmentShader.includes('<colorspace_fragment>'), !display);
    assert.ok(material.fragmentShader.includes('1.0-clamp(p.a,0.0,1.0)'));
    assert.deepEqual(
      material.uniforms.ground.value,
      display ? original.clone().convertLinearToSRGB() : original,
    );
    assert.deepEqual(clear, original);
    layers.reset();
    assert.equal(layers.next({ width: 320, height: 240 }, camera, null, 1), world);
    assert.equal(world.width, 320);
    layers.dispose();
  }
});

test('Points use logical pixel size, camera attenuation, clipping and map toggles', () => {
  const { scene, draw, batches, sync } = fixture();
  const camera = new T.PerspectiveCamera(65, 4 / 3, 1, 100);
  const geometry = new T.BufferGeometry();
  geometry.setAttribute('position', new T.Float32BufferAttribute([0, 0, -10, 0, 0, 5], 3));
  const material = new T.PointsMaterial({
    map: texture(),
    size: 8,
    blending: T.AdditiveBlending,
    depthTest: false,
    transparent: true,
  });
  scene.add(new T.Points(geometry, material));
  for (const attenuate of [true, false]) {
    material.sizeAttenuation = attenuate;
    const state = draw(camera, 4, 2, true);
    assert.equal(state.expandedPoints, 1);
    assert.equal(state.palette[3] & 255, 32 | 128);
    const [{ vertices, matrix }] = batches.values();
    const project = (i) =>
      new T.Vector3()
        .fromArray(vertices, i * 8)
        .applyMatrix4(matrix)
        .project(camera);
    close((project(2).y - project(0).y) * 240, attenuate ? (8 * 240) / 10 : 16);
    material.map = null;
  }
  assert.equal(batches.size, 1);
  sync.dispose();
});
