import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

const core = pathToFileURL(
  resolve(process.env.THREE_DIR || '../three.js', 'build/three.core.js'),
).href;
registerHooks({
  resolve(name, context, next) {
    if (name === './three.core.js') return { shortCircuit: true, url: core };
    return next(name, context);
  },
});
const T = await import(core);
const { SceneSync } = await import('../../../packages/three/scene.js');

function texture() {
  return new T.DataTexture(new Uint8Array([255, 64, 128, 255, 0, 255, 255, 255]), 2, 1);
}

function fixture() {
  const scene = new T.Scene();
  const camera = new T.PerspectiveCamera();
  camera.position.z = 5;
  const info = { render: { frame: 0 } };
  const sync = new SceneSync();
  const images = new Map(),
    batches = new Map();
  const backend = {
    upload(id, vertices) {
      this.vertices = vertices;
      batches.delete(id);
    },
    pbr_image(id, width, height, pixels) {
      if (!width) {
        assert(images.delete(id));
        return;
      }
      assert.equal(pixels.length, width * height * 4);
      assert(!images.has(id));
      images.set(id, pixels.slice());
    },
    pbr_maps(id, rough, metal, normal, params) {
      for (const ref of [rough, metal, normal]) if (ref) assert(images.has(ref));
      batches.set(id, { rough, metal, normal, params });
    },
    remove(id) {
      batches.delete(id);
    },
    sync: () => 0,
    draws: () => batches.size,
    instances: () => 1,
    dispatches: () => 0,
    path: () => 'Direct',
    adapter: () => 'Test',
    render: () => true,
  };
  const draw = () => {
    sync.draw(backend, scene, camera, 320, 200, 0, info);
    return info.tide;
  };
  const orm = texture();
  const material = new T.MeshStandardMaterial({
    roughnessMap: orm,
    metalnessMap: orm,
    normalMap: texture(),
  });
  const mesh = new T.Mesh(new T.PlaneGeometry(), material);
  scene.add(mesh);
  return { mesh, material, scene, orm, images, batches, backend, draw };
}

test('linear source lifetime, independent material bindings, edits and final release', () => {
  const { scene, mesh, material, orm, draw, images, batches } = fixture();
  const copy = mesh.clone();
  copy.material = material.clone();
  copy.material.normalScale.set(0.3, -0.5);
  scene.add(copy);
  const first = draw();
  assert.equal(first.surfaceBatches, 2);
  assert.equal(first.materialSlots, 1);
  assert.equal(first.textureUploads, 2);
  assert.equal(first.textureBytes, 16);
  const [a, b] = batches.values();
  assert.equal(a.rough, b.metal);
  assert.equal(a.params[2], 1);
  assert.equal(b.params[1], -0.5);
  assert.equal(draw().surfaceEdits, 0);
  material.normalScale.x = 0;
  const changed = draw();
  assert.equal(changed.surfaceEdits, 1);
  assert.equal(changed.geometryUploads, 0);
  assert.equal(changed.textureUploads, 0);
  orm.image.data[1] = 27;
  orm.needsUpdate = true;
  const revised = draw();
  assert.equal(revised.textureUploads, 1);
  assert.equal(revised.geometryUploads, 0);
  assert.equal(revised.surfaceEdits, 2);
  assert(!images.has(a.rough));
  assert.equal(images.get([...batches.values()][0].rough)[1], 27);
  scene.remove(mesh);
  draw();
  assert.equal(images.size, 2);
  scene.clear();
  draw();
  assert.equal(images.size, 0);
});

test('bind raw UVs beside vertex colors, independently transform each map and retry failed binds', () => {
  const { mesh, material, draw, batches, backend, images } = fixture();
  mesh.geometry.setAttribute(
    'color',
    new T.Float32BufferAttribute(new Float32Array(12).fill(1), 3),
  );
  material.vertexColors = true;
  material.map = texture();
  material.map.offset.set(3, 4);
  material.metalnessMap = material.roughnessMap.clone();
  material.metalnessMap.repeat.set(2, 1);
  material.metalnessMap.flipY = true;
  material.metalnessMap.wrapT = T.MirroredRepeatWrapping;
  const submit = backend.pbr_maps;
  backend.pbr_maps = () => {
    throw Error('test failure');
  };
  assert.throws(draw, /test failure/);
  assert.equal(images.size, 0);
  backend.pbr_maps = submit;
  assert.equal(draw().surfaceEdits, 1);
  const { params, rough, metal } = [...batches.values()][0];
  assert.equal(params[2], 0);
  assert.equal(rough, metal);
  assert.equal(params[6], 3);
  assert.equal(params[20], 2);
  assert.equal(params[27], -3);
  assert.deepEqual([...backend.vertices.slice(6, 8)], [0, 1]);
  assert.equal(backend.vertices[5], 0x404040); // Float vertex colors reserve 4× HDR headroom.
  material.map.offset.x++;
  assert.equal(draw().geometryUploads, 0);
  mesh.geometry.attributes.position.needsUpdate = true;
  assert.equal(draw().surfaceEdits, 1);
});

test('pending images use factors, unsupported inputs are explicit', () => {
  const { draw, material, mesh } = fixture();
  material.normalMap = new T.Texture();
  assert.equal(draw().pendingSurfaceMaps, 1);
  material.normalMap.image = texture().image;
  assert.equal(draw().textureUploads, 1);
  mesh.geometry.attributes.position.needsUpdate = true;
  material.normalMapType = T.ObjectSpaceNormalMap;
  assert.throws(draw, /tangent-space/);
  material.normalMapType = T.TangentSpaceNormalMap;
  assert.equal(draw().surfaceEdits, 1);
  material.normalMap.format = T.RGBAIntegerFormat;
  assert.throws(draw, /RGBA8/);
  material.normalMap.format = T.RGBAFormat;
  material.normalMap.colorSpace = T.SRGBColorSpace;
  assert.throws(draw, /linear 2D/);
  material.normalMap = null;
  material.roughnessMap.channel = 1;
  assert.throws(draw, /UV0/);
  material.roughnessMap.channel = 0;
  mesh.geometry.deleteAttribute('uv');
  assert.throws(draw, /need UVs/);
});
