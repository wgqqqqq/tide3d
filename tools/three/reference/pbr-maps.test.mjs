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

// Tag plus property mask in BatchRenderer::physical_maps.
const factor = (bits) => (1 << 13) | bits;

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
    pbr_maps(id, rough, metal, normal, params, emission) {
      for (const ref of [rough, metal, normal, emission]) if (ref) assert(images.has(ref));
      batches.set(id, { rough, metal, normal, params, emission });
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
  const draw = (renderer = null, activeScene = scene) => {
    sync.draw(
      backend,
      activeScene,
      camera,
      320,
      200,
      0,
      info,
      {},
      false,
      null,
      0,
      'error',
      null,
      renderer && (() => null),
      undefined,
      1,
      false,
      renderer,
    );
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
  return { mesh, material, scene, orm, images, batches, backend, draw, info };
}

test('Phong keeps its linear specular tint on resident geometry', () => {
  const { mesh, batches, draw } = fixture();
  const mat = (mesh.material = new T.MeshPhongMaterial({ specular: 0xffaa00, shininess: 5 }));
  draw();
  const uniforms = () => [...batches.values()][0].params;
  assert.deepEqual(Array.from(uniforms().slice(56)), [1, Math.fround(mat.specular.g), 0, 6]);
  mat.specular.set(0x220000);
  mat.shininess = 10;
  assert.equal(draw().geometryUploads, 0);
  assert.equal(uniforms()[56], Math.fround(mat.specular.r));
  assert.equal(uniforms()[59], 11);
});

test('Phong combines a color specular mask with tangent normals and an independent alpha mask', () => {
  const { mesh, backend, images, draw, scene } = fixture();
  const m = (mesh.material = new T.MeshPhongMaterial({
    normalMap: texture(),
    specularMap: texture(),
    alphaMap: new T.CanvasTexture(texture().image),
    shininess: 35,
    alphaTest: 0.5,
    side: T.BackSide,
  }));
  m.specularMap.colorSpace = T.SRGBColorSpace;
  m.alphaMap.magFilter = T.NearestFilter;
  m.alphaMap.wrapT = T.RepeatWrapping;
  m.alphaMap.repeat.y = 4.5;
  const calls = [],
    mip = [];
  backend.physical_maps = (id, handles, params) => calls.push({ handles, params });
  backend.pbr_mips = (id, w, h, data, srgb) => {
    mip.push(srgb);
    backend.pbr_image(id, w, h, data);
  };
  backend.render = (_w, _h, _view, palette) => {
    if (scene.children.length) assert.equal(palette[4], 1024);
    return true;
  };
  assert.equal(draw().textureUploads, 3);
  const [{ handles, params }] = calls;
  assert.deepEqual(mip, [false]);
  assert.ok(handles[0] && handles[2] && handles[8]);
  assert.equal(params[2], -1);
  assert.equal(params[59], 36);
  assert.equal(params[87], 1 | 4); // Clamp S and nearest mag, linear min.
  assert.equal(params[89], 4.5);
  assert.equal(params[91], -2);
  m.normalScale.setScalar(2);
  assert.equal(draw().textureUploads, 0);
  assert.deepEqual([...calls.at(-1).params.slice(0, 2)], [2, 2]);
  m.normalMap = null;
  assert.equal(draw().geometryUploads, 0);
  assert.ok(!images.has(handles[2]));
  m.specularMap.dispose();
  assert.equal(images.size, 0);
  assert.equal(draw().textureUploads, 2);
  scene.clear();
  draw();
  assert.equal(images.size, 0);
});

test('a source shared by floor samplers retains both revisions across draws and resampling', () => {
  const { mesh, backend, draw, scene } = fixture();
  const floor = new T.CanvasTexture(texture().image);
  floor.wrapS = floor.wrapT = T.RepeatWrapping;
  floor.repeat.set(1000, 1000);
  floor.colorSpace = T.SRGBColorSpace;
  const sharp = floor.clone();
  sharp.magFilter = sharp.minFilter = T.NearestFilter;
  sharp.generateMipmaps = false;
  mesh.material = new T.MeshBasicMaterial({ map: floor });
  scene.add(new T.Mesh(mesh.geometry, new T.MeshBasicMaterial({ map: sharp })));
  scene.add(new T.Mesh(new T.PlaneGeometry(), new T.MeshStandardMaterial({ map: floor })));
  const uploads = [];
  backend.mip_base = () => assert.fail('generated mipmaps need only a shared base upload');
  backend.pbr_mips = () => assert.fail('no auxiliary maps');
  backend.upload = (id, vertices, indices, width, height, data, key, flags) =>
    uploads.push({ width, height, key, flags, bytes: data.byteLength });
  assert.equal(draw().textureBytes, 16);
  const [a, b, c] = uploads;
  assert.equal(a.flags, 4096 | 16 | 1024 | 32);
  assert.equal(b.flags, 2048 | 8 | 16 | 32 | 256 | 1024);
  assert.notEqual(a.key, b.key);
  assert.equal(c.key, a.key);
  assert.equal(c.bytes, 0);
  assert.equal(draw().textureUploads, 0);
  floor.needsUpdate = true;
  assert.equal(draw().textureUploads, 2);
  assert.equal(draw().textureUploads, 0);
  sharp.magFilter = sharp.minFilter = T.LinearFilter;
  assert.equal(draw().textureUploads, 1);
  assert.equal(uploads.at(-1).flags, 2048 | 16 | 32 | 1024);
  assert.equal(draw().textureUploads, 0);
});

test('mip contents follow color space while each surface retains its own filters and derivatives', () => {
  const { mesh, backend, images, draw, scene, info } = fixture();
  const data = new T.Texture(texture().image);
  const coat = data.clone(),
    emission = data.clone();
  coat.anisotropy = 16;
  coat.wrapS = T.MirroredRepeatWrapping;
  emission.colorSpace = T.SRGBColorSpace;
  const m = (mesh.material = new T.MeshPhysicalMaterial({
    normalMap: data,
    roughnessMap: data,
    metalnessMap: data,
    aoMap: data,
    clearcoat: 1,
    clearcoatNormalMap: coat,
    emissiveMap: emission,
    emissive: 0xffffff,
  }));
  const calls = [],
    mip = [];
  backend.pbr_ao = () => {};
  backend.physical_maps = (id, handles, params) => calls.push({ handles, params });
  backend.pbr_mips = (id, w, h, data, srgb) => {
    mip.push(srgb);
    backend.pbr_image(id, w, h, data);
  };
  assert.equal(draw().textureUploads, 2);
  assert.deepEqual(mip, [false, true]);
  const [{ handles, params }] = calls;
  for (const i of [2, 4, 5]) assert.equal(handles[i], handles[0]);
  assert.equal(handles[1], 0);
  assert.equal(params[118], factor(2048 | 4096));
  assert.notEqual(handles[3], handles[0]);
  assert.equal(params[2], 0);
  assert.equal(params[31], 1);
  assert.equal(params[63], (15 << 5) | 3);
  assert.equal(info.warnings?.length ?? 0, 0);
  m.clearcoatNormalScale.y = -2;
  data.minFilter = T.NearestMipmapNearestFilter;
  data.anisotropy = 4;
  assert.equal(draw().textureUploads, 0);
  assert.deepEqual(
    info.warnings.map((w) => w.code),
    ['PHYSICAL_NORMAL_FILTER'],
  );
  assert.equal(calls.at(-1).params[31], 1 | 8 | 16);
  assert.equal(calls.at(-1).params[93], -2);
  assert.equal(draw().surfaceEdits, 0);
  data.needsUpdate = true;
  assert.equal(draw().textureUploads, 2);
  assert.equal(images.size, 2);
  scene.clear();
  draw();
  assert.equal(images.size, 0);
});

test('fragment AO shares the ORM allocation without baking shadows into vertex tint', () => {
  const { material, orm, images, backend, draw } = fixture();
  let sample;
  backend.pbr_ao = (id, rough, metal, normal, params, emission, ao) => {
    assert.equal(rough, ao);
    sample = params;
  };
  material.aoMap = orm;
  material.aoMapIntensity = 0.6;
  const info = draw();
  assert.equal(info.fragmentAO, 1);
  assert.equal(info.vertexAO, 0);
  assert.equal(images.size, 2);
  assert.equal(sample.length, 56);
  assert.equal(sample[47], Math.fround(0.6));
  material.aoMapIntensity = 0.2;
  assert.equal(draw().textureUploads, 0);
  assert.equal(sample[47], Math.fround(0.2));
  orm.offset.x = 0.5;
  draw();
  assert.equal(sample[50], 0.5);
  material.aoMapIntensity = 0;
  assert.equal(draw().fragmentAO, 0);
  assert.equal(images.size, 2);
});

test('UV1 AO retains GPU sampling across texture and negative tile edits', () => {
  const { material, mesh, backend, draw } = fixture();
  backend.pbr_ao = () => {};
  const ao = (material.aoMap = texture());
  ao.channel = 1;
  assert.throws(() => draw({}), /UV1 aoMap requires uv1/);
  const uv = mesh.geometry.attributes.uv;
  const secondary = uv.clone();
  mesh.geometry.setAttribute('uv1', secondary);
  secondary.setXY(0, -0.25, 2.5);
  const info = draw({});
  assert.equal(info.fragmentAO, 1);
  assert.equal(info.vertexAO, 0);
  const vertex = backend.vertices;
  assert.equal(vertex[3], 12); // tile -1, normal +Z
  assert.equal(vertex[4], 8);
  assert.equal(vertex[5] & 4095, Math.round(0.75 * 4095));
  assert.equal(vertex[5] >> 12, Math.round(0.5 * 4095));
  assert.equal(vertex[6], uv.getX(0));
  assert.equal(vertex[7], uv.getY(0));
  ao.offset.x = 0.5;
  assert.equal(draw({}).geometryUploads, 0);
  secondary.setXY(0, 1.25, -1);
  secondary.needsUpdate = true;
  assert.equal(draw({}).geometryUploads, 1);
  assert.equal(backend.vertices[3], 16);
  assert.equal(backend.vertices[4], -4);
  ao.channel = 0;
  assert.equal(draw({}).geometryUploads, 1);
  assert.equal(backend.vertices[3], 0);
});

test('shared single-sided meshes reverse winding on reflected transforms', () => {
  const { scene, mesh, material, backend, draw } = fixture();
  let sides;
  backend.render = (_w, _h, _view, rows) => {
    sides = Array.from(rows).filter((_, i) => i % 8 === 4);
    return true;
  };
  const other = mesh.clone();
  other.scale.x = -1;
  scene.add(other);
  draw();
  assert.deepEqual(sides, [2048, 1024]);
  assert.equal(mesh.material, other.material);
  material.side = T.BackSide;
  draw();
  assert.deepEqual(sides, [1024, 2048]);
  material.side = T.DoubleSide;
  draw();
  assert.deepEqual(sides, [0]);
});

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

test('environment image revisions, light edits, failed updates, pending input and release', () => {
  const { scene, draw, backend } = fixture();
  const images = [],
    lights = [];
  backend.environment_image = (w, h, bytes, srgb, flip) =>
    images.push([w, h, bytes.slice(), srgb, flip]);
  backend.environment_light = (intensity, yaw) => lights.push([intensity, yaw]);
  const env = texture();
  env.mapping = T.EquirectangularReflectionMapping;
  scene.environment = env;
  const first = draw();
  assert.equal(first.environmentMap, 'equirectangular');
  assert.equal(first.environmentBakes, 1);
  assert.deepEqual(images[0], [2, 1, env.image.data, false, false]);
  assert.deepEqual(lights, [[1, 0]]);
  assert.equal(draw().textureBytes, 0);
  scene.environmentIntensity = 0;
  scene.environmentRotation.y = 0.7;
  const changed = draw();
  assert.equal(changed.environmentIntensity, 0);
  assert.equal(changed.environmentBakes, 0);
  assert.equal(changed.geometryUploads, 0);
  assert.deepEqual(lights, [
    [1, 0],
    [0, 0.7],
  ]);
  assert.equal(images.length, 1);
  const upload = backend.environment_image;
  backend.environment_image = () => {
    throw Error('failed bake');
  };
  env.image.data[0] = 27;
  env.needsUpdate = true;
  assert.throws(draw, /failed bake/);
  backend.environment_image = upload;
  const retry = draw();
  assert.equal(retry.textureBytes, 8);
  assert.equal(retry.geometryUploads, 0);
  assert.equal(images[1][2][0], 27);
  assert.deepEqual(lights.at(-1), [0, 0.7]);
  env.flipY = true;
  env.colorSpace = T.SRGBColorSpace;
  assert.equal(draw().environmentBakes, 1);
  assert.deepEqual(images.at(-1).slice(-2), [true, true]);
  scene.environment = new T.Texture();
  scene.environment.mapping = T.EquirectangularReflectionMapping;
  assert.equal(draw().environmentMap, 'pending');
  assert.deepEqual(images.at(-1).slice(0, 2), [0, 0]);
  scene.environment.image = texture().image;
  assert.equal(draw().environmentBakes, 1);
  scene.environment = null;
  assert.equal(draw().environmentMap, 'none');
  assert.deepEqual(images.at(-1).slice(0, 2), [0, 0]);
  draw();
  assert.equal(images.length, 6);
});

test('unsupported scene environments, overlapping maps and invalid light settings are explicit', () => {
  const { scene, draw, backend, material } = fixture();
  const env = texture();
  scene.environment = env;
  assert.throws(draw, /live renderer/);
  backend.environment_image = backend.environment_light = () => {};
  assert.throws(draw, /equirectangular/);
  env.mapping = T.EquirectangularReflectionMapping;
  env.type = T.FloatType;
  assert.throws(draw, /RGBA8/);
  env.type = T.UnsignedByteType;
  for (const value of [-1, NaN, Infinity, 1e100]) {
    scene.environmentIntensity = value;
    assert.throws(draw, /environmentIntensity/);
  }
  scene.environmentIntensity = 1;
  scene.environmentRotation.x = 1;
  assert.throws(draw, /environmentRotation/);
  scene.environmentRotation.x = 0;
  material.envMap = env;
  assert.throws(draw, /per-material envMap/);
});

test('HDR views preserve the exact byte offset and reuse the probe across light edits', () => {
  const { scene, backend, draw } = fixture();
  const words = new Uint16Array([0xeeee, 0x4400, 0x3800, 0x4000, 0x3c00, 0xeeee]);
  const env = new T.DataTexture(words.subarray(1, 5), 1, 1, T.RGBAFormat, T.HalfFloatType);
  env.mapping = T.EquirectangularReflectionMapping;
  env.flipY = true;
  env.colorSpace = T.LinearSRGBColorSpace;
  scene.environment = env;
  const calls = [];
  backend.environment_image = backend.environment_light = () => {};
  backend.environment_hdr = (w, h, data, flip) => calls.push([w, h, ...data, flip]);
  const first = draw();
  assert.equal(first.environmentMap, 'equirectangular-hdr');
  assert.equal(first.environmentBakes, 1);
  assert.deepEqual(calls, [[1, 1, 0, 68, 0, 56, 0, 64, 0, 60, true]]);
  scene.environmentRotation.y = 0.75;
  scene.environmentIntensity = 0.25;
  assert.equal(draw().environmentBakes, 0);
  assert.equal(calls.length, 1);
  env.colorSpace = T.SRGBColorSpace;
  assert.throws(draw, /linear RGBA16F/);
  env.colorSpace = T.LinearSRGBColorSpace;
  env.image.data = words;
  env.needsUpdate = true;
  assert.throws(draw, /RGBA16F environment pixels/);
});

test('shared linear HDR follows source revisions, scene switches and disposal', () => {
  const { scene, backend, mesh, draw } = fixture();
  mesh.material = new T.MeshPhysicalMaterial();
  const other = new T.Scene();
  const make = (value) => {
    const words = new Uint16Array(8).fill(value);
    const map = new T.DataTexture(words, 2, 1, T.RGBAFormat, T.HalfFloatType);
    map.mapping = T.EquirectangularReflectionMapping;
    return map;
  };
  const a = make(0x3c00);
  const b = make(0x4000);
  scene.environment = scene.background = a;
  other.environment = other.background = b;
  const requests = [];
  backend.environment_light = backend.physical_maps = () => {};
  backend.environment_image = (w, h) => {
    assert.deepEqual([w, h], [0, 0]);
    requests.push(null);
  };
  backend.environment_hdr = (w, h, bytes, flip, retain) => {
    assert.deepEqual([w, h, flip, retain], [2, 1, false, true]);
    requests.push(bytes[1]);
  };
  assert.equal(draw().environmentBakes, 1);
  scene.backgroundRotation.y = 0.4;
  scene.backgroundIntensity = 0.25;
  assert.equal(draw().textureBytes, 0);
  assert.equal(draw(null, other).environmentBakes, 1);
  a.dispose(); // an inactive texture must not release the current scene's sky
  assert.equal(draw(null, other).textureBytes, 0);
  b.image.data[0] = 0x4200;
  b.needsUpdate = true;
  assert.equal(draw(null, other).environmentBakes, 1);
  assert.equal(draw().environmentBakes, 1);
  scene.background = scene.environment = null;
  assert.equal(draw().environmentMap, 'none');
  assert.equal(draw(null, other).environmentBakes, 1);
  assert.deepEqual(requests, [0x3c, 0x40, 0x42, 0x3c, null, 0x42]);
});

test('screen transmission retains the shared linear HDR sky once and reports limitations', () => {
  const { scene, backend, mesh, draw, info } = fixture();
  const env = new T.DataTexture(new Uint16Array(4), 1, 1, T.RGBAFormat, T.HalfFloatType);
  env.mapping = T.EquirectangularReflectionMapping;
  scene.background = env;
  const requests = [];
  let view;
  backend.render = (_w, _h, packet) => {
    view = Array.from(packet);
    return true;
  };
  backend.physical_maps = backend.environment_image = backend.environment_light = () => {};
  backend.environment_hdr = (_w, _h, _data, _flip, transmission) => requests.push(transmission);
  const paint = (mesh.material = new T.MeshPhysicalMaterial({ envMap: env, normalMap: texture() }));
  paint.normalMap.anisotropy = 16;
  assert.equal(draw().environmentBakes, 1);
  assert.equal(draw().environmentApproximations, 0);
  // An unblurred sky and its refractions reuse a single HDR upload,
  // even when the active probe comes from the material's envMap.
  assert.deepEqual(requests, [true]);
  paint.transmission = 1;
  assert.equal(draw().environmentBakes, 0);
  assert.deepEqual(view.slice(-11, -5), [16777218, 1, -1, 0, 2, 0]);
  scene.backgroundIntensity = 2;
  paint.thickness = 2;
  paint.envMapIntensity = 0.5;
  assert.equal(draw().environmentBakes, 0);
  assert.deepEqual(view.slice(-11, -5), [16777218, 2, -1, 0, 2, 0]);
  paint.transmission = 0;
  draw();
  assert.deepEqual(view.slice(-6), [16777218, 2, -1, 0, 2, 0]);
  paint.transmission = 1;
  draw();
  assert.deepEqual(requests, [true]);
  env.flipY = true;
  assert.equal(draw().environmentBakes, 1);
  assert.deepEqual(view.slice(-11, -5), [16777218, 2, 1, 0, 2, 0]);
  scene.background = null;
  assert.equal(draw().environmentBakes, 0);
  assert.equal(view.length, 61);
  assert.equal(view.at(-1), -1);
  assert.deepEqual(
    info.warnings.map((w) => w.code),
    ['PHYSICAL_NORMAL_FILTER', 'TRANSMISSION_SCREEN_SPACE'],
  );
  paint.transmission = NaN;
  assert.throws(draw, /transmission/);
});

test('coat and substrate normals use independent UVs, scales and revisions', () => {
  const { mesh, backend, images, draw } = fixture();
  const calls = [];
  backend.physical_maps = (id, handles, params) => calls.push({ handles, params });
  const normal = texture(),
    coat = normal.clone();
  coat.repeat.set(10, 6);
  const m = (mesh.material = new T.MeshPhysicalMaterial({
    clearcoat: 1,
    normalMap: normal,
    normalScale: new T.Vector2(0.25, 0.25),
    clearcoatNormalMap: coat,
    clearcoatNormalScale: new T.Vector2(2, -2),
  }));
  assert.equal(draw().textureUploads, 1);
  assert.equal(images.size, 1);
  const [{ handles, params }] = calls;
  assert.equal(handles.length, 9);
  assert.equal(handles[2], handles[5]);
  assert.equal(params.length, 120);
  assert.deepEqual([...params.slice(92, 94)], [2, -2]);
  assert.equal(params[60], 10);
  assert.equal(params[65], 6);
  assert.equal(params[28], 1);
  assert.equal(draw().surfaceEdits, 0);
  m.clearcoatNormalScale.y = 0.2;
  const edit = draw();
  assert.equal(edit.geometryUploads, 0);
  assert.equal(edit.textureUploads, 0);
  assert.equal(calls.at(-1).params[93], Math.fround(0.2));
  m.clearcoatNormalMap = texture();
  draw();
  assert.equal(images.size, 2);
  m.clearcoat = 0;
  draw();
  assert.equal(images.size, 1);
  m.clearcoatNormalMap.channel = 1;
  draw();
  m.clearcoat = 1;
  assert.throws(draw, /UV0/);
});

test('glass maps work without a probe, share allocations, keep the green alpha transform and release', () => {
  const { mesh, scene, backend, images, draw } = fixture();
  const calls = [];
  backend.physical_maps = (id, handles, params) => calls.push({ handles, params });
  backend.environment_image = backend.environment_light = () => {};
  const map = texture(),
    alpha = texture();
  alpha.wrapT = T.RepeatWrapping;
  alpha.repeat.set(1, 3.5);
  const m = (mesh.material = new T.MeshPhysicalMaterial({
    transparent: true,
    transmission: 0.8,
    thickness: 2.5,
    ior: 1.25,
    attenuationDistance: 4,
    attenuationColor: 0xff0000,
    transmissionMap: map,
    thicknessMap: map,
    alphaMap: alpha,
  }));
  assert.equal(draw().environmentBakes, 0);
  assert.equal(calls.length, 1);
  assert.equal(images.size, 2);
  scene.environment = texture();
  scene.environment.mapping = T.EquirectangularReflectionMapping;
  assert.equal(draw().physicalApproximations, 1);
  const [{ handles, params }] = calls;
  assert.equal(handles[7], 0);
  assert.equal(params[106], factor(512 | 1024));
  assert.notEqual(handles[6], handles[8]);
  assert.equal(images.size, 2);
  assert.equal(params[89], 3.5);
  assert.deepEqual([...params.slice(94, 96)], [Math.fround(0.8), 1.25]);
  assert.deepEqual([...params.slice(100, 106)], [1, 0, 0, 0.25, 2.5, 1]);
  m.ior = 1.6;
  m.thickness = 0.2;
  assert.equal(draw().surfaceEdits, 1);
  assert.equal(calls.at(-1).params[95], Math.fround(1.6));
  m.transmission = 0;
  draw();
  assert.equal(images.size, 1);
  m.transmission = 1;
  m.thickness = -1;
  assert.throws(draw, /thickness/);
  m.thickness = 1;
  m.dispersion = 1;
  assert.equal(draw().surfaceEdits, 1);
  assert.deepEqual([...calls.at(-1).params.slice(56, 60)], [1, 0, 0, 0]);
  assert.equal(draw().surfaceEdits, 0);
  m.dispersion = -0.5;
  assert.throws(draw, /dispersion/);
  m.dispersion = Infinity;
  assert.throws(draw, /dispersion/);
  m.dispersion = 0;
  m.ior = 0.8;
  assert.throws(draw, /ior/);
  scene.remove(mesh);
  draw();
  assert.equal(images.size, 0);
});

test('scalar clearcoat needs no UVs and updates without changing geometry', () => {
  const { mesh, batches, draw } = fixture();
  mesh.geometry.deleteAttribute('uv');
  mesh.material = new T.MeshPhysicalMaterial({ clearcoat: 0.5, clearcoatRoughness: 0.25 });
  draw();
  assert.equal([...batches.values()][0].params[3], 128 + 256 * 64);
  mesh.material.clearcoatRoughness = 1;
  assert.equal(draw().geometryUploads, 0);
  assert.equal([...batches.values()][0].params[3], 128 + 256 * 255);
  mesh.material.clearcoatRoughness = NaN;
  assert.throws(draw, /invalid clearcoat/);
});

test('independent emission reuses surface bytes across views, edits, replaces and releases', () => {
  const { material, orm, images, batches, draw, scene } = fixture();
  material.emissive.set(0xffffff);
  const mask = (material.emissiveMap = orm.clone());
  mask.colorSpace = T.SRGBColorSpace;
  mask.wrapS = T.RepeatWrapping;
  mask.flipY = true;
  assert.equal(draw().textureUploads, 2);
  const binding = () => [...batches.values()][0];
  assert.equal(binding().emission, binding().rough);
  assert.deepEqual(
    [...binding().params.slice(36, 47)].map((v) => v + 0),
    [1, 0, 0, 2, 0, 1, 0, -1, 1, 1, 0],
  );
  assert.equal(draw().surfaceEdits, 0);
  mask.offset.x = 2;
  mask.colorSpace = T.LinearSRGBColorSpace;
  mask.magFilter = T.LinearFilter;
  const edited = draw();
  assert.equal(edited.surfaceEdits, 1);
  assert.equal(edited.geometryUploads, 0);
  assert.equal(edited.textureBytes, 0);
  assert.equal(binding().params[38], 2);
  assert.equal(binding().params[44], 0);
  assert.equal(binding().params[45], 0);
  material.emissiveMap = texture();
  assert.equal(draw().textureUploads, 1);
  const old = binding().emission;
  material.emissiveMap.image.data[0] = 123;
  material.emissiveMap.needsUpdate = true;
  assert.equal(draw().textureUploads, 1);
  assert(!images.has(old));
  assert.equal(images.get(binding().emission)[0], 123);
  material.emissiveMap = null;
  draw();
  assert.equal(images.size, 2);
  assert.equal(binding().emission, 0);
  scene.clear();
  draw();
  assert.equal(images.size, 0);
});

test('emissiveMap alone needs UVs, shared base samples once, unsupported inputs fail', () => {
  const { mesh, material, batches, draw, images } = fixture();
  material.normalMap = material.metalnessMap = material.roughnessMap = null;
  material.emissive.set(0xffffff);
  const map = (material.emissiveMap = texture());
  assert.equal(draw().independentEmissiveMaps, 1);
  map.channel = 1;
  assert.throws(draw, /emissiveMap on UV0/);
  map.channel = 0;
  map.type = T.FloatType;
  assert.throws(draw, /RGBA8 emissiveMap/);
  map.type = T.UnsignedByteType;
  material.map = map;
  assert.equal(draw().textureUploads, 1);
  assert.equal(images.size, 0);
  const [shared] = batches.values();
  assert.equal(shared.emission, 0);
  assert.equal(shared.params[46], 1);
  assert.equal(draw().textureUploads, 0);
  material.map = null;
  mesh.geometry.deleteAttribute('uv');
  assert.throws(draw, /need UVs/);
});

test('base DataTexture respects minification and invalidates its pyramid only on edits', () => {
  const { mesh, backend, draw } = fixture();
  const map = texture();
  mesh.material = new T.MeshStandardMaterial({ map });
  const uploads = [];
  backend.mip_base = (id, width, height, flags, data) =>
    uploads.push({ width, height, flags, data });
  draw();
  draw();
  assert.equal(uploads.length, 1);
  assert.ok(uploads[0].flags & 2048);
  assert.equal(uploads[0].data.length, 8);
  map.mipmaps = [map.image, { width: 1, height: 1, data: new Uint8Array([0, 255, 0, 255]) }];
  map.minFilter = T.LinearMipmapLinearFilter;
  draw();
  draw();
  assert.equal(uploads.length, 2);
  assert.equal(uploads[1].flags, 128 | 8);
  assert.deepEqual([...uploads[1].data], [...map.image.data, 0, 255, 0, 255]);
  map.mipmaps[1].data[0] = 70;
  map.needsUpdate = true;
  draw();
  assert.equal(uploads[2].data[8], 70);
  mesh.material.normalMap = texture();
  assert.throws(draw, /map.mipmaps needs a mesh/);
  mesh.material.normalMap = null;
  map.mipmaps.pop();
  map.needsUpdate = true;
  assert.throws(draw, /complete mipmaps chain/);
  map.mipmaps.push({ width: 1, height: 1, data: new Uint8Array(3) });
  assert.throws(draw, /mipmaps\[1\]/);
  map.mipmaps[1].data = new Uint8Array(4);
  draw();
  assert.equal(uploads.length, 4);
});

test('trilinear emissive mip revisions stay separate from ORM and single-level views', () => {
  const { material, orm, images, batches, backend, draw, scene } = fixture();
  material.emissive.set(0xffffff);
  const mask = (material.emissiveMap = orm.clone());
  mask.magFilter = T.LinearFilter;
  mask.minFilter = T.LinearMipmapLinearFilter;
  mask.generateMipmaps = true;
  mask.colorSpace = T.SRGBColorSpace;
  const generations = [];
  backend.pbr_mips = function (id, w, h, bytes, srgb) {
    generations.push(srgb);
    this.pbr_image(id, w, h, bytes);
  };
  const binding = () => [...batches.values()][0];
  draw();
  assert.notEqual(binding().emission, binding().rough);
  const first = binding().emission;
  assert.equal(draw().surfaceEdits, 0);
  mask.colorSpace = T.LinearSRGBColorSpace;
  draw();
  assert.ok(!images.has(first));
  assert.deepEqual(generations, [true, false]);
  material.map = mask;
  draw();
  assert.equal(binding().params[46], 2);
  assert.notEqual(binding().emission, 0);
  material.map = null;
  mask.minFilter = T.LinearFilter;
  draw();
  assert.equal(binding().emission, binding().rough);
  scene.clear();
  draw();
  assert.equal(images.size, 0);
});

test('normal, global and local clipping records remain independent across material edits', () => {
  const { mesh, scene, backend, draw } = fixture();
  const local = new T.Plane(new T.Vector3(0, 1, 0), 2);
  const global = new T.Plane(new T.Vector3(1, 0, 0), -1);
  const renderer = { clippingPlanes: [global], localClippingEnabled: true };
  const normal = (mesh.material = new T.MeshNormalMaterial({
    clippingPlanes: [local],
    clipIntersection: true,
    clipShadows: true,
  }));
  scene.add(new T.Mesh(mesh.geometry, new T.MeshBasicMaterial()));
  let rows;
  backend.render = (w, h, view, palette) => {
    rows = [...view.slice(56)];
    assert.equal(palette.length, 16);
    return true;
  };
  draw(renderer);
  assert.deepEqual(
    rows,
    [16777222, -1, 1, 0, 0, -1, 16777220, 0, 13, 0, 0, 1, 16777222, 0, 0, 1, 0, 2],
  );
  local.constant = 4;
  assert.equal(draw(renderer).geometryUploads, 0);
  assert.equal(rows.at(-1), 4);
  renderer.localClippingEnabled = false;
  renderer.clippingPlanes = [];
  draw(renderer);
  assert.deepEqual(rows, [16777220, 0, 1, 0, 0, 0]);
  renderer.clippingPlanes = [new T.Plane(new T.Vector3(), 0)];
  assert.throws(() => draw(renderer), /non-degenerate/);
  normal.normalMap = texture();
  assert.throws(() => draw({}), /smooth geometry normals/);
});

test('Basic cubemaps switch reflection to refraction without uploading another probe', () => {
  const { mesh, backend, draw } = fixture();
  const faces = Array.from(
    { length: 6 },
    () => new T.DataTexture(Uint8Array.of(127, 67, 222, 255), 1, 1),
  );
  const cube = new T.CubeTexture(faces);
  mesh.material = new T.MeshBasicMaterial({
    envMap: cube,
    reflectivity: 0.75,
    refractionRatio: 0.5,
  });
  let rows;
  backend.physical_maps = backend.environment_image = backend.environment_light = () => {};
  backend.render = (w, h, view) => {
    rows = [...view.slice(56)];
    return true;
  };
  assert.equal(draw().environmentBakes, 1);
  assert.deepEqual(rows, [16777220, 0, 2, 0.75, 0.5, 0]);
  cube.mapping = T.CubeRefractionMapping;
  assert.equal(draw().environmentBakes, 0);
  assert.deepEqual(rows, [16777220, 0, 3, 0.75, 0.5, 0]);
  mesh.material.combine = T.AddOperation;
  assert.throws(draw, /cube maps require/);
  mesh.material = new T.MeshPhongMaterial({
    envMap: cube,
    reflectivity: 0.75,
    refractionRatio: 0.5,
  });
  assert.equal(draw().environmentBakes, 0);
  assert.deepEqual(rows, [16777220, 0, 3, 0.75, 0.5, 0]);
  mesh.material.reflectivity = 0;
  assert.equal(draw().environmentBakes, 0);
  assert.deepEqual(rows, [16777220, 0, 3, 0, 0.5, 0]);
  mesh.material.combine = T.AddOperation;
  assert.throws(draw, /cube maps require/);
});

test('physical color and factor masks route to free slots with independent transforms and release', () => {
  const { mesh, backend, draw, images } = fixture();
  const calls = [];
  backend.physical_maps = (id, handles, params) => calls.push({ handles, params });
  const mask = texture();
  const rough = mask.clone();
  rough.repeat.x = 3;
  const m = (mesh.material = new T.MeshPhysicalMaterial({
    clearcoat: 1,
    clearcoatRoughness: 1,
    clearcoatMap: mask,
    clearcoatRoughnessMap: rough,
  }));
  assert.equal(draw().textureUploads, 1);
  assert.equal(calls[0].handles[6], calls[0].handles[7]);
  assert.equal(calls[0].params[68], 1);
  assert.equal(calls[0].params[76], 3);
  assert.deepEqual([...calls[0].params.slice(106, 108)], [factor(1), factor(2)]);
  assert.equal(draw().surfaceEdits, 0);
  m.specularIntensityMap = mask;
  assert.equal(draw().textureUploads, 0);
  assert.equal(calls.at(-1).params[106], factor(1 | 4));
  m.clearcoat = 0;
  m.specularColorMap = texture();
  m.specularColorMap.colorSpace = T.SRGBColorSpace;
  assert.equal(draw().textureUploads, 1);
  assert.deepEqual([...calls.at(-1).params.slice(106, 108)], [factor(4), factor(8)]);
  assert.equal(calls.at(-1).params[3], 1 << 20);
  m.specularColorMap = null;
  m.transmission = 0.5;
  m.transmissionMap = mask;
  assert.equal(draw().textureUploads, 0);
  assert.deepEqual([...calls.at(-1).params.slice(106, 108)], [factor(512 | 4), 0]);
  assert.equal(images.size, 1);
  m.transmission = 0;
  m.specularIntensityMap = null;
  draw();
  assert.equal(images.size, 0);
});

test('thin films and sheen update weighted uniforms, channels and map ownership', () => {
  const { mesh, backend, draw, images } = fixture();
  const calls = [];
  const data = texture();
  const m = (mesh.material = new T.MeshPhysicalMaterial({
    iridescence: 0.75,
    iridescenceIOR: 1.75,
    iridescenceThicknessMinimum: 120,
    iridescenceThicknessMaximum: 420,
    iridescenceMap: data,
    iridescenceThicknessMap: data.clone(),
  }));
  assert.throws(draw, /physical or alpha maps/);
  backend.physical_maps = (id, handles, params) => calls.push({ handles, params });
  m.iridescenceThicknessMap.offset.y = 0.25;
  assert.equal(draw().textureUploads, 1);
  assert.equal(calls[0].handles[6], calls[0].handles[7]);
  assert.equal(calls[0].params[82], 0.25);
  assert.deepEqual(
    [...calls[0].params.slice(106, 112)],
    [factor(16), factor(32), 0.75, 1.75, 120, 420],
  );
  m.iridescenceThicknessMaximum = 500;
  assert.equal(draw().geometryUploads, 0);
  assert.equal(calls.at(-1).params[111], 500);
  m.sheen = 0.5;
  m.sheenColor.setRGB(1, 0.5, 0.25);
  m.sheenRoughness = 0.75;
  m.sheenColorMap = texture();
  m.sheenColorMap.colorSpace = T.SRGBColorSpace;
  m.sheenRoughnessMap = texture();
  assert.equal(draw().textureUploads, 2);
  assert.equal(images.size, 3);
  assert.equal(calls.at(-1).params[3], 1 << 16);
  assert.deepEqual([...calls.at(-1).params.slice(118)], [factor(64), factor(128)]);
  m.iridescence = 0;
  assert.equal(draw().textureUploads, 0);
  assert.equal(images.size, 2);
  assert.deepEqual(
    [...calls.at(-1).params.slice(106, 116)],
    [factor(64), factor(128), 0, 0, 0, 0, 0.5, 0.25, 0.125, 0.75],
  );
  m.sheenColorMap.colorSpace = T.NoColorSpace;
  assert.equal(draw().textureUploads, 0);
  assert.equal(calls.at(-1).params[106], factor(64));
  assert.equal(calls.at(-1).params[3], 0);
  assert.equal(draw().surfaceEdits, 0);
  data.dispose();
  assert.equal(images.size, 2);
  m.sheenColorMap.dispose();
  assert.equal(images.size, 0);
  m.sheen = 0;
  m.iridescence = 1;
  m.iridescenceThicknessMinimum = 501;
  assert.throws(draw, /thickness/);
  m.iridescenceThicknessMinimum = 0;
  m.iridescenceThicknessMap.colorSpace = T.SRGBColorSpace;
  assert.throws(draw, /linear 2D/);
  m.iridescenceThicknessMap = null;
  m.iridescenceThicknessMinimum = 100;
  m.iridescenceThicknessMaximum = 0;
  draw();
  assert.deepEqual([...calls.at(-1).params.slice(110, 112)], [0, 0]);
});

test('thirteen physical roles share four samples and preserve independent channels', () => {
  const { mesh, backend, draw, images } = fixture();
  let binding;
  backend.physical_maps = (id, handles, params) => {
    binding = { handles, params };
  };
  const film = texture(),
    coat = texture(),
    tint = texture(),
    brush = texture();
  tint.colorSpace = T.SRGBColorSpace;
  const m = (mesh.material = new T.MeshPhysicalMaterial({
    roughnessMap: coat,
    metalnessMap: coat.clone(),
    clearcoat: 0.7,
    clearcoatRoughness: 0.4,
    clearcoatMap: coat,
    clearcoatRoughnessMap: coat,
    iridescence: 0.5,
    iridescenceMap: film,
    iridescenceThicknessMap: film.clone(),
    transmission: 0.3,
    thickness: 1,
    transmissionMap: film,
    thicknessMap: film,
    specularIntensityMap: tint,
    specularColorMap: tint,
    sheen: 1,
    sheenColorMap: tint,
    sheenRoughnessMap: tint.clone(),
    anisotropy: 1,
    anisotropyMap: brush,
  }));
  assert.equal(draw().textureUploads, 4);
  assert.equal(binding.handles.length, 9);
  assert.equal(binding.params.length, 120);
  const masks = () => [118, 119, 106, 107].map((i) => binding.params[i]);
  assert.deepEqual(masks(), [
    factor(1 | 2 | 2048 | 4096),
    factor(256),
    factor(16 | 32 | 512 | 1024),
    factor(4 | 8 | 64 | 128),
  ]);
  assert.equal(binding.params[3] >>> 16, 1 << 4);
  assert.equal(draw().surfaceEdits, 0);
  // Aliasing the source alone is insufficient. A UV, filter or color
  // change would require a fifth independent sample. Never drop a role.
  const alternate = m.sheenRoughnessMap;
  alternate.offset.x = 0.5;
  assert.throws(draw, /four distinct physical factor samples/);
  alternate.offset.x = 0;
  alternate.magFilter = T.LinearFilter;
  assert.throws(draw, /four distinct physical factor samples/);
  alternate.magFilter = tint.magFilter;
  alternate.colorSpace = T.NoColorSpace;
  assert.throws(draw, /four distinct physical factor samples/);
  alternate.colorSpace = T.SRGBColorSpace;
  assert.equal(draw().textureUploads, 0);
  assert.equal(images.size, 4);
  m.iridescenceThicknessMap.colorSpace = T.SRGBColorSpace;
  assert.throws(draw, /linear 2D/);
  m.iridescenceThicknessMap.colorSpace = T.NoColorSpace;
  m.anisotropy = 0;
  alternate.offset.x = 0.5;
  assert.equal(draw().textureUploads, 0);
  assert.equal(images.size, 3);
  assert.equal(binding.handles[1], binding.handles[7]);
  assert.equal(binding.params[119], factor(128));
  assert.equal(binding.params[22], 0.5);
  tint.needsUpdate = true;
  assert.equal(draw().textureUploads, 1);
  assert.equal(images.size, 3);
  alternate.dispose();
  assert.equal(images.size, 0);
});

test('anisotropy tracks tangent revisions, rotation and derivative UV requirements', () => {
  const { mesh, backend, draw, images } = fixture();
  const calls = [];
  backend.physical_maps = (id, handles, params) => calls.push({ handles, params });
  const m = (mesh.material = new T.MeshPhysicalMaterial({
    anisotropy: 0.75,
    anisotropyMap: texture(),
  }));
  const g = mesh.geometry;
  g.computeTangents();
  assert.equal(draw().physicalApproximations, 1);
  assert.deepEqual([...calls[0].params.slice(116, 118)], [0.75, 0]);
  assert.equal(calls[0].params[106], factor(256));
  assert.ok(backend.vertices[5] >= 0x800000);
  m.anisotropyRotation = Math.PI / 2;
  assert.equal(draw().geometryUploads, 0);
  assert.equal(calls.at(-1).params[117], 0.75);
  const old = backend.vertices[5];
  g.attributes.tangent.setW(0, -g.attributes.tangent.getW(0));
  g.attributes.tangent.needsUpdate = true;
  assert.equal(draw().geometryUploads, 1);
  assert.equal(backend.vertices[5] ^ old, 0x400000);
  m.anisotropyMap = null;
  g.deleteAttribute('uv');
  draw();
  assert.equal(images.size, 0);
  g.deleteAttribute('tangent');
  assert.throws(draw, /need UVs/);
  m.anisotropy = 0;
  draw();
  m.anisotropy = -1;
  assert.throws(draw, /anisotropy/);
});

test('bundle groups keep ordinary toon draws when a native GPU command bundle is absent', async () => {
  const { mesh, scene, backend, draw } = fixture();
  const { BundleGroup, MeshToonNodeMaterial } = await import(
    '../../../packages/three/node-groups.js'
  );
  const group = new BundleGroup();
  group.needsUpdate = true;
  assert.equal(group.version, 1);
  scene.add(group);
  group.add(mesh);
  mesh.material = new MeshToonNodeMaterial({ color: 0xf02010 });
  let flags;
  backend.render = (w, h, view, palette) => {
    flags = palette[3];
    return true;
  };
  draw();
  assert.equal(flags & 3, 2);
  group.visible = false;
  draw();
  assert.equal(flags, undefined);
});

test('a Basic mirror does not alter the PBR intensity or retain a previous cube while loading', () => {
  const { scene, backend, draw } = fixture();
  const cube = new T.CubeTexture(
    Array.from({ length: 6 }, () => new T.DataTexture(Uint8Array.of(50, 75, 125, 255), 1, 1)),
  );
  const mirror = new T.Mesh(new T.PlaneGeometry(), new T.MeshBasicMaterial({ envMap: cube }));
  scene.add(mirror);
  let rows;
  const uploads = [];
  backend.physical_maps = backend.environment_light = () => {};
  backend.environment_image = (w) => uploads.push(w);
  backend.render = (w, h, view) => {
    rows = [...view.slice(56)];
    return true;
  };
  assert.equal(draw({}).environmentIntensity, 0);
  scene.environment = cube;
  scene.environmentIntensity = 2.75;
  assert.equal(draw({}).environmentIntensity, 2.75);
  scene.children.reverse();
  assert.equal(draw({}).environmentIntensity, 2.75);
  assert.deepEqual(uploads, [4]);
  scene.environment = null;
  mirror.material.envMap = new T.CubeTexture();
  assert.equal(draw({}).environmentMap, 'pending');
  assert.deepEqual(uploads, [4, 0]);
  assert.equal(rows[2], 0);
  mirror.material.envMap = cube;
  assert.equal(draw({}).environmentBakes, 1);
  assert.equal(rows[2], 2);
  cube.dispose();
  assert.deepEqual(uploads, [4, 0, 4, 0]);
});

test('direct cube uploads preserve orientation, independent sky rotation and revision lifetime', () => {
  const { scene, backend, draw } = fixture();
  const faces = Array.from({ length: 6 }, (_, f) => {
    const bytes = new Uint8Array(16);
    for (let i = 0; i < 4; i++) bytes.set([10 * f + i, 0, 0, 255], i * 4);
    return new T.DataTexture(bytes, 2, 2);
  });
  const cube = new T.CubeTexture(faces);
  cube.colorSpace = T.SRGBColorSpace;
  scene.background = scene.environment = cube;
  const uploads = [],
    releases = [],
    gains = [];
  backend.environment_cube = (side, bytes, hdr, srgb, sigma) => {
    assert.deepEqual([side, bytes.length, hdr, srgb, sigma], [2, 96, false, true, 0]);
    uploads.push([...bytes.filter((_, i) => i % 4 === 0)]);
  };
  backend.environment_image = (width) => releases.push(width);
  backend.environment_light = (intensity, yaw) => gains.push([intensity, yaw]);
  backend.physical_maps = () => {};
  assert.equal(draw({}).environmentMap, 'cube');
  // File cubes reflect X. The X faces swap, all faces mirror horizontally.
  assert.deepEqual(
    uploads[0],
    [1, 0, 2, 3, 4, 5].flatMap((f) => [1, 0, 3, 2].map((k) => 10 * f + k)),
  );
  scene.backgroundRotation.y = 0.7;
  scene.backgroundIntensity = 0.6;
  assert.equal(draw({}).textureUploads, 0);
  assert.deepEqual(gains, [[1, 0]]);
  scene.environmentRotation.y = 0.4;
  assert.equal(draw({}).environmentBakes, 0);
  assert.deepEqual(gains.at(-1), [1, 0.4]);
  cube.flipY = true;
  draw({});
  assert.deepEqual(uploads[1].slice(0, 4), [13, 12, 11, 10]);
  faces[1].image.data[12] = 99;
  faces[1].needsUpdate = true;
  draw({});
  assert.equal(uploads[2][0], 99);
  assert.equal(uploads[0][2], 13);
  cube.dispose();
  assert.deepEqual(releases, [0]);
  scene.background = scene.environment = null;
  draw({});
  assert.deepEqual(releases, [0]);
});

test('HDR room capture retains emissive highlights, depth and the angular blur request', async () => {
  const { PMREMGenerator } = await import('../../../packages/three/probes.js');
  const { scene, draw, backend } = fixture();
  const renderer = { info: { warnings: [] } };
  const generator = new PMREMGenerator(renderer);
  const panel = new T.Mesh(
    new T.PlaneGeometry(2, 2),
    new T.MeshLambertMaterial({
      color: 0,
      emissive: 0xff0000,
      emissiveIntensity: 12,
    }),
  );
  panel.position.z = -2;
  const occluded = panel.clone();
  occluded.material = new T.MeshBasicMaterial({ color: 0x00ff00 });
  occluded.position.z = -3;
  const room = new T.Scene().add(panel, occluded);
  const snapshot = generator.fromScene(room, 0.04);
  assert.equal(renderer.info.warnings[0].code, 'PROBE_ROOM');
  scene.environment = snapshot.texture;
  panel.visible = false;
  const values = [];
  backend.physical_maps = backend.environment_image = backend.environment_light = () => {};
  backend.environment_hdr = () => assert.fail('expected a native cube');
  backend.environment_cube = (side, bytes, hdr, srgb, sigma) => {
    assert.deepEqual([side, bytes.length, hdr, srgb], [256, 6 * 256 * 256 * 8, true, false]);
    const pixels = new Uint16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 2);
    const center = (side * side * 5 + (side + 1) * (side >> 1)) * 4;
    values.push([
      sigma,
      ...Array.from(pixels.subarray(center, center + 3), T.DataUtils.fromHalfFloat),
    ]);
  };
  assert.equal(draw().environmentMap, 'cube-hdr');
  assert.deepEqual(values, [[0.04, 12, 0, 0]]);
  const second = generator.fromScene(room);
  scene.environment = second.texture;
  assert.equal(draw().environmentBakes, 1);
  assert.deepEqual(values[1], [0, 0, 1, 0]);
  snapshot.dispose();
  assert.equal(draw().environmentBakes, 0);
  second.dispose();
});

test('a PMREM snapshot can share its original sky until the faces change', async () => {
  const { PMREMGenerator } = await import('../../../packages/three/probes.js');
  const { scene, material, backend, draw } = fixture();
  const cube = new T.CubeTexture(
    Array.from({ length: 6 }, () => new T.DataTexture(Uint8Array.of(44, 64, 12, 255), 1, 1)),
  );
  scene.background = cube;
  const snapshot = new PMREMGenerator({}).fromCubemap(cube);
  material.envMap = snapshot.texture;
  backend.environment_cube = backend.environment_image = backend.environment_light = () => {};
  backend.physical_maps = () => {};
  cube.needsUpdate = true;
  draw({});
  assert.equal(draw({}).textureUploads, 0);
  cube.images[0].image.data[0] = 120;
  cube.images[0].needsUpdate = true;
  const changed = draw({});
  assert.equal(changed.environmentBakes, 0);
  assert.equal(changed.textureUploads, 1);
  snapshot.dispose();
});

test('a rotated HDR cube camera keeps point attenuation in local face coordinates', async () => {
  const { CubeCamera, WebGLCubeRenderTarget } = await import(
    '../../../packages/three/cube-camera.js'
  );
  const target = new WebGLCubeRenderTarget(32, { type: T.HalfFloatType });
  const camera = new CubeCamera(0.1, 8, target);
  const panel = new T.Mesh(new T.PlaneGeometry(2, 2), new T.MeshLambertMaterial());
  panel.position.z = -2;
  const light = new T.PointLight(0xffffff, 16 * Math.PI, 4, 2);
  const scene = new T.Scene().add(panel, light, camera);
  const center = (face) => T.DataUtils.fromHalfFloat(target.texture.images[face].data[16 * 33 * 4]);
  camera.update({}, scene);
  const value = center(5);
  assert.ok(Math.abs(value - 4 * (1 - 1 / 16) ** 2) < 0.02);
  camera.rotation.y = Math.PI / 2;
  camera.update({}, scene);
  assert.equal(center(0), value);
  assert.equal(center(5), 0);
  light.distance = 1;
  camera.update({}, scene);
  assert.equal(center(0), 0);
  target.dispose();
});

test('double-sided transmission tracks winding, forced single pass and per-batch dispersion', () => {
  const { mesh, scene, backend, draw } = fixture();
  const records = new Map();
  backend.physical_maps = (id, _textures, params) => records.set(id, [...params.slice(56, 58)]);
  backend.remove = (id) => records.delete(id);
  const glass = (mesh.material = new T.MeshPhysicalMaterial({
    transmission: 1,
    dispersion: 4,
    side: T.DoubleSide,
    transparent: true,
  }));
  draw();
  assert.deepEqual([...records.values()], [[4, 2]]);
  glass.forceSinglePass = true;
  assert.equal(draw().surfaceEdits, 1);
  assert.deepEqual([...records.values()], [[4, 1]]);
  mesh.scale.x = -1;
  assert.equal(draw().surfaceEdits, 1);
  assert.deepEqual([...records.values()], [[4, -1]]);
  glass.transparent = false;
  scene.add(new T.Mesh(mesh.geometry, glass));
  draw();
  assert.deepEqual([...records.values()].sort(), [
    [4, -1],
    [4, 1],
  ]);
  glass.side = T.FrontSide;
  glass.dispersion = 2;
  draw();
  assert.deepEqual(
    [...records.values()],
    [
      [2, 0],
      [2, 0],
    ],
  );
});

test('shared opaque physical meshes retain separate transmission order and live resources', () => {
  const { mesh, scene, backend, draw, images } = fixture();
  const material = (mesh.material = new T.MeshPhysicalMaterial({
    transmission: 1,
    transmissionMap: texture(),
  }));
  const other = new T.Mesh(mesh.geometry, material);
  other.position.z = -1;
  const group = new T.Group();
  group.renderOrder = 3;
  group.add(other);
  scene.add(group);
  let view;
  backend.physical_maps = () => {};
  backend.render = (_w, _h, packet) => {
    view = Array.from(packet);
    return true;
  };
  const glass = draw();
  assert.equal(glass.transmissionBatches, 2);
  assert.equal(images.size, 1);
  assert.equal(view.at(-1), -2);
  assert.notEqual(view.at(-9), view.at(-5));
  assert.deepEqual(view.slice(-8, -5), [0, 0, mesh.id]);
  assert.deepEqual(view.slice(-4, -1), [3, 0, other.id]);
  other.renderOrder = -2;
  assert.equal(draw().geometryUploads, 0);
  assert.deepEqual(view.slice(-4, -1), [3, -2, other.id]);
  other.visible = false;
  assert.equal(draw().transmissionBatches, 1);
  assert.equal(images.size, 1);
  material.transmission = 0;
  assert.equal(draw().transmissionBatches, 0);
  assert.equal(images.size, 0);
});

test('shared blurred HDR sky uses the active probe in both the camera and transmission', () => {
  const { scene, mesh, backend, draw } = fixture();
  const hdr = new T.DataTexture(new Uint16Array(4), 1, 1, T.RGBAFormat, T.HalfFloatType);
  hdr.mapping = T.EquirectangularReflectionMapping;
  scene.environment = scene.background = hdr;
  scene.backgroundBlurriness = 0.25;
  scene.backgroundIntensity = 2;
  mesh.material = new T.MeshPhysicalMaterial({ transmission: 1 });
  const uploads = [];
  let view;
  backend.environment_hdr = (_w, _h, _pixels, _flip, copy) => uploads.push(copy);
  backend.environment_image = backend.environment_light = backend.physical_maps = () => {};
  backend.render = (_w, _h, packet) => {
    view = Array.from(packet);
    return true;
  };
  assert.equal(draw().environmentBakes, 1);
  assert.deepEqual(view.slice(-11, -5), [16777218, 2, -1, 0.25, 0, 0]);
  scene.backgroundBlurriness = 0.5;
  scene.backgroundRotation.y = 0.25;
  assert.equal(draw().environmentBakes, 0);
  assert.deepEqual(view.slice(-11, -5), [16777218, 2, -1, 0.5, 0, 0]);
  scene.backgroundBlurriness = 0;
  assert.equal(draw().environmentBakes, 1);
  assert.deepEqual(uploads, [false, true]);
  scene.backgroundBlurriness = 1.1;
  assert.throws(draw, /TIDE_SKY_UNSUPPORTED/);
});

test('ORM color views and derivative bump inputs update independently on the same mesh', () => {
  const { material, orm, draw, batches } = fixture();
  const record = () => [...batches.values()][0].params;
  material.normalMap = null;
  material.bumpMap = texture();
  material.bumpScale = 0.2;
  orm.colorSpace = T.SRGBColorSpace;
  draw();
  assert.equal(record()[3], 7 << 16);
  assert.equal(record()[0], Math.fround(0.2));
  material.bumpScale = -0.5;
  assert.equal(draw().textureUploads, 0);
  assert.equal(record()[0], -0.5);
  material.normalMap = texture();
  orm.colorSpace = T.NoColorSpace;
  draw();
  assert.equal(record()[3], 0);
  assert.equal(record()[0], 1);
});
