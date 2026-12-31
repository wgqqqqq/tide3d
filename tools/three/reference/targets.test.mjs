// Verify the command protocol without a GPU. post.mjs exercises the real
// compiler, shader execution, attachment resize and pixel readback.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const core = pathToFileURL(
  resolve(process.env.THREE_DIR || '../three.js', 'build/three.core.js'),
).href;
registerHooks({
  resolve(name, context, next) {
    if (name === './three.core.js') return { url: core, shortCircuit: true };
    return next(name, context);
  },
});
const T = await import(core);
const { TargetPasses, validateTarget } = await import('../../../packages/three/targets.js');
test('target pass retains resource and program handles, resizes and rejects feedback', () => {
  const draws = [],
    images = [],
    released = [];
  let programs = 0,
    buffers = 0;
  const backend = {
    adapter: () => 'Test',
    target_draw(id, w, h, commands, values) {
      assert.ok(values.length > 0);
      draws.push({ id, commands });
      return true;
    },
    target_program() {
      programs++;
    },
    target_buffer() {
      buffers++;
    },
    target_image(id, w, h) {
      images.push([id, w, h]);
    },
    target_release(id) {
      released.push(id);
    },
  };
  const passes = new TargetPasses(backend);
  const scene = new T.Scene(),
    camera = new T.PerspectiveCamera(60, 1, 0.1, 100);
  camera.position.z = 3;
  const mesh = new T.Mesh(new T.BoxGeometry(), new T.MeshBasicMaterial());
  scene.add(mesh);
  const target = new T.WebGLRenderTarget(32, 32, { type: T.HalfFloatType });
  const info = { render: { frame: 0 } };
  const draw = (t) => passes.draw(t, scene, camera, { width: 64, height: 64 }, new T.Color(), info);
  draw(target);
  for (const k of ['matrixMs', 'batchMs', 'syncMs', 'submitMs']) assert.equal(info.tide[k], null);
  const before = buffers;
  draw(target);
  assert.equal(programs, 1);
  assert.equal(images.length, 1);
  assert.equal(buffers, before);
  assert.equal(info.tide.geometryBytes, 0);
  assert.equal(info.tide.passDraws, 1);
  mesh.material.map = target.texture;
  draw(null);
  assert.equal(draws.at(-1).commands[9], images[0][0]);
  assert.equal(draws.at(-1).id, 0);
  target.setSize(12, 24);
  assert.ok(released.includes(images[0][0]));
  assert.throws(() => draw(null), /sampled before rendering/);
  mesh.material.map = null;
  draw(target);
  assert.deepEqual(images[1].slice(1), [12, 24]);
  mesh.material.map = target.texture;
  assert.throws(() => draw(target), /feedback loop/);
  mesh.material.map = null;
  target.dispose();
  mesh.geometry.dispose();
  passes.dispose();
});
test('unknown target features cannot silently change the render path', () => {
  for (const samples of [0, 1, 4]) {
    validateTarget(new T.WebGLRenderTarget(16, 16, { samples }));
  }
  for (const samples of [-1, 2, 8]) {
    assert.throws(() => validateTarget(new T.WebGLRenderTarget(16, 16, { samples })), /samples/);
  }
  validateTarget(new T.WebGLRenderTarget(16,16,{depthTexture:new T.DepthTexture(16,16)}));
  assert.throws(
    () =>
      validateTarget(new T.WebGLRenderTarget(16, 16, { samples:4, depthTexture: new T.DepthTexture(16, 16) })),
    /depthTexture/,
  );
  for (const count of [2,3,4]) validateTarget(new T.WebGLRenderTarget(16, 16, { count }));
  assert.throws(() => validateTarget(new T.WebGLRenderTarget(16, 16, { count: 5 })), /RGBA/);
});

test('multipass uses retained visibility and resets reused uniform padding and counters', () => {
  const scene = new T.Scene(),
    camera = new T.PerspectiveCamera(45, 1, 0.1, 100);
  camera.position.z = 5;
  const geo = new T.BoxGeometry(),
    mat = new T.MeshBasicMaterial();
  for (let i = 0; i < 20; i++) scene.add(new T.Mesh(geo, mat));
  let changed = true;
  const passes = new TargetPasses({
    adapter: () => 'mock',
    createTransformTree: () => ({
      scan(root) {
        root.updateMatrixWorld();
        return { branches: [], nodes: 21, updates: 0, writes: 0 };
      },
      cull(_planes, count, edits) {
        assert.equal(count, 20);
        assert.equal(edits.length, changed ? 140 : 0);
        const mask = new Uint8Array(count).fill(1);
        mask[0] = 2;
        return { mask, transformed: changed ? count : 0, unresolved: 0 };
      },
    }),
    target_program() {},
    target_buffer() {},
    target_image() {},
    target_draw(_id, _w, _h, _commands, values) {
      assert.ok(values.length > 1024);
      assert.ok(values.slice(4, 64).every((x) => x === 0));
      assert.equal(values[64], 1);
      values[4] = 7;
      return true;
    },
  });
  const info = { render: { frame: 0 }, measureTimings: true };
  for (const edit of [true, false]) {
    changed = edit;
    passes.draw(null, scene, camera, { width: 64, height: 64 }, new T.Color(), info);
    assert.equal(info.render.calls, 19);
    assert.equal(info.tide.nativeCulled, 1);
    assert.equal(info.tide.renderWorldTests, 20);
    assert.equal(info.tide.renderWorldEdits, edit ? 20 : 0);
    assert.equal(info.tide.nativeCullBytes, 192 + 20 + (edit ? 1120 : 0));
    for (const k of ['batchMs', 'syncMs', 'submitMs']) assert.ok(Number.isFinite(info.tide[k]));
  }
});

test('compact draw edits track each attachment and keep live values out of the cache', () => {
  const draws = [],
    uploads = [];
  let reject = false;
  const passes = new TargetPasses({
    adapter: () => 'Test',
    target_program() {},
    target_buffer() {},
    target_image() {},
    target_release() {},
    target_draw() {
      assert.fail('unexpected legacy submission');
    },
    target_attributes(id, count, widths, columns) {
      uploads.push({ id, count, widths, columns });
    },
    target_draw_compact(id, count, edits, values) {
      if (reject) throw Error('rejected pass');
      draws.push({ id, count, edits: [...edits], values: [...values] });
      return true;
    },
  });
  const scene = new T.Scene(),
    camera = new T.PerspectiveCamera(60, 1, 0.1, 100),
    geometry = new T.BoxGeometry(),
    material = new T.MeshBasicMaterial(),
    a = new T.Mesh(geometry, material),
    b = new T.Mesh(geometry, material),
    target = new T.WebGLRenderTarget(32, 32),
    info = { render: { frame: 0 } };
  camera.position.z = 4;
  scene.add(a, b);
  const draw = (attachment = target) => {
    passes.draw(attachment, scene, camera, { width: 64, height: 64 }, new T.Color(), info);
    assert.equal(info.tide.passDraws, info.render.calls);
    const { edits, values } = draws.at(-1);
    assert.equal(info.tide.passBytes, 4 * (edits.length + values.length));
    return info.tide.passEdits;
  };
  assert.equal(draw(), 2);
  assert.equal(uploads.length, 1);
  assert.equal(uploads[0].columns[0].buffer, geometry.attributes.position.array.buffer);
  const initial = draws.at(-1);
  assert.equal(draw(null), 2);
  camera.position.x = 0.25;
  material.color.setHex(0x00ff00);
  a.position.x = 0.5;
  assert.equal(draw(), 0);
  const moved = draws.at(-1);
  assert.equal(moved.values[36], 0.25);
  assert.equal(moved.values[40 + 12], 0.5);
  assert.notDeepEqual(moved.values.slice(40 + 41), initial.values.slice(40 + 41));
  assert.equal(moved.edits.length, 0);
  assert.ok(info.tide.passBytes < info.tide.passExpandedBytes);
  assert.equal(draw(null), 0);
  b.visible = false;
  assert.equal(draw(), 0);
  assert.equal(info.tide.passDraws, 1);
  b.visible = true;
  assert.equal(draw(), 1);
  assert.equal(draws.at(-1).edits[0], 1);
  geometry.setDrawRange(0, 3);
  assert.equal(draw(), 2);
  assert.equal(uploads.length, 1);
  geometry.attributes.position.needsUpdate = true;
  assert.equal(draw(), 0);
  assert.equal(uploads.length, 2);
  reject = true;
  assert.throws(() => draw(), /rejected pass/);
  reject = false;
  assert.equal(draw(), 2);
  assert.equal(draw(), 0);
  target.setSize(12, 24);
  assert.equal(draw(), 2);
  assert.notEqual(draws.at(-1).id, initial.id);
  passes.dispose();
});

test('compact ShaderMaterial keeps mutable uniforms and texture changes identical to legacy', () => {
  let packet, legacy;
  const backend = {
    adapter: () => 'mock',
    target_program() {},
    target_buffer() {},
    target_image() {},
    target_release() {},
    target_draw(_id, _w, _h, commands, values) {
      legacy = { commands: [...commands], values: [...values] };
      return true;
    },
  };
  const old = new TargetPasses(backend);
  const next = new TargetPasses({
    ...backend,
    target_draw_compact(_id, _count, edits, values) {
      packet = { edits: [...edits], values: [...values] };
      return true;
    },
  });
  const texture = () => new T.DataTexture(new Uint8Array([1, 2, 3, 4]), 1, 1);
  let time = 3;
  const uniforms = {
    time: {
      get value() {
        return time;
      },
    },
    stops: { value: [new T.Vector2(0, 1), new T.Vector2(2, 3)] },
    image: { value: texture() },
  };
  const mat = new T.ShaderMaterial({
    uniforms,
    vertexShader: 'void main(){ gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }',
    fragmentShader:
      'uniform float time; uniform vec2 stops[2]; uniform sampler2D image; void main(){gl_FragColor=time*texture2D(image, stops[0]);}',
  });
  const scene = new T.Scene();
  const camera = new T.PerspectiveCamera(60, 1, 0.1, 100);
  camera.position.set(1, 1, 5);
  const mesh = new T.Mesh(new T.BoxGeometry(), mat);
  mesh.rotation.set(1, 0.4, -0.3);
  scene.add(mesh);
  const info = { render: { frame: 0 } };
  let row;
  function draw(changed) {
    for (const passes of [old, next]) {
      passes.draw(null, scene, camera, { width: 64, height: 64 }, new T.Color(), info);
    }
    const { edits, values: v } = packet;
    assert.equal(info.tide.passEdits, changed ? 1 : 0);
    if (changed) row = [...edits.slice(1, 8), 64, 84 + edits[8], ...edits.slice(10)];
    assert.deepEqual(row, legacy.commands);
    const aligned = [
      ...v.slice(0, 4),
      ...new Array(60).fill(0),
      ...v.slice(40, 56),
      ...v.slice(4, 36),
      ...v.slice(56, 72),
      ...v.slice(72, 75),
      0,
      ...v.slice(75, 78),
      0,
      ...v.slice(78, 81),
      0,
      0,
      0,
      0,
      0,
      ...v.slice(36, 40),
      ...v.slice(81),
    ];
    assert.equal(info.tide.passExpandedBytes, 4 * (legacy.commands.length + legacy.values.length));
    assert.deepEqual(aligned, legacy.values);
    assert.equal(v[81], time);
    assert.equal(v[90], uniforms.stops.value[1].y);
  }
  draw(true);
  time++;
  uniforms.stops.value[1].set(-2, -3);
  draw(false);
  uniforms.image.value = texture();
  draw(true);
  draw(false);
  old.dispose();
  next.dispose();
});

test('lit cameras use a scene pass and clear reuses the recorded attachment until resize', async () => {
  const { requiresScenePass, readsTarget } = await import('../../../packages/three/targets.js');
  const scene = new T.Scene();
  const target = new T.WebGLRenderTarget(80, 40);
  const screen = new T.Mesh(
    new T.PlaneGeometry(),
    new T.MeshBasicMaterial({ map: target.texture }),
  );
  const model = new T.Mesh(new T.BoxGeometry(), new T.MeshStandardMaterial());
  scene.add(screen, model);
  assert.ok(requiresScenePass(scene));
  model.visible = false;
  assert.ok(!requiresScenePass(scene));
  assert.ok(readsTarget(scene));
  const history = [],
    drops = [];
  const passes = new TargetPasses({
    target_image() {},
    target_buffer() {},
    target_release(id) {
      drops.push(id);
    },
    target_draw(id, w, h, cmd, values) {
      history.push([id, cmd.length, ...values]);
      return true;
    },
  });
  const id = passes.attachment(target);
  const clear = (t) => passes.clear(t, { width: 640, height: 480 }, new T.Color(0xff0000));
  clear(target);
  clear(null);
  assert.deepEqual(history, [
    [id, 0, 1, 0, 0, 1],
    [0, 0, 1, 0, 0, 1],
  ]);
  target.setSize(160, 80);
  assert.deepEqual(drops, [id]);
  assert.notEqual(passes.attachment(target), id);
  target.dispose();
  passes.dispose();
  assert.equal(drops.length, 2);
});

test('MSAA attachment, program and canvas depth track target properties and resize', () => {
  const images = [],
    programs = [],
    released = [];
  const passes = new TargetPasses({
    adapter: () => 'mock',
    target_draw: () => true,
    target_buffer() {},
    target_image: (id, width, height, flags) => images.push({ id, width, height, flags }),
    target_program: (_, __, params) => programs.push([...params]),
    target_release: (id) => released.push(id),
  });
  const scene = new T.Scene(),
    camera = new T.PerspectiveCamera(55, 1, 0.1, 10);
  const t = new T.WebGLRenderTarget(48, 48, { type: T.HalfFloatType, samples: 4 });
  camera.position.z = 3;
  scene.add(new T.Mesh(new T.BoxGeometry(), new T.MeshBasicMaterial()));
  const info = { render: { frame: 0 } };
  const draw = (target) =>
    passes.draw(target, scene, camera, { width: 64, height: 64 }, new T.Color(), info);
  draw(t);
  draw(t);
  assert.equal(images.length, 1);
  assert.equal(images[0].flags & 71, 71);
  t.samples = 0;
  draw(t);
  assert.equal(images[1].flags & 71, 7);
  assert.equal(programs.length, 2);
  t.samples = 4;
  draw(t);
  assert.equal(images[2].flags & 71, 71);
  assert.equal(programs.length, 2);
  t.setSize(12, 20);
  draw(t);
  assert.ok(released.includes(images[0].id));
  assert.equal(images[3].width, 12);
  assert.equal(images[3].height, 20);
  assert.equal(programs.length, 2);
  t.depthBuffer = false;
  draw(t);
  assert.equal(images[4].flags & 71, 67);
  assert.equal(programs[2][2] & 4, 0);
  draw(null);
  assert.equal(programs[3][1], 0);
  assert.equal(programs[3][2] & 4, 4);
  t.dispose();
  passes.dispose();
});

test('target material blend and color write changes invalidate shader state', () => {
  const flags = [];
  const passes = new TargetPasses({
    adapter: () => 'mock',
    target_draw: () => true,
    target_buffer() {},
    target_program: (_, __, params) => flags.push(params[2]),
    target_release() {},
  });
  const scene = new T.Scene(),
    camera = new T.PerspectiveCamera(60, 1, 0.1, 10);
  const material = new T.MeshBasicMaterial({ transparent: true });
  scene.add(new T.Mesh(new T.PlaneGeometry(), material));
  camera.position.z = 3;
  const run = () =>
    passes.draw(null, scene, camera, { width: 32, height: 32 }, new T.Color(), {
      render: { frame: 0 },
    });
  run();
  material.blending = T.AdditiveBlending;
  run();
  material.premultipliedAlpha = true;
  run();
  material.colorWrite = false;
  run();
  material.blending = T.NoBlending;
  run();
  assert.deepEqual(
    flags.map((f) => f & (32 | 256 | 512 | 1024)),
    [32, 256, 256 | 1024, 256 | 1024 | 512, 1024 | 512],
  );
  material.blending = T.CustomBlending;
  assert.throws(run, /unsupported material blending/);
  passes.dispose();
});

test('fragment sampling, LOD diagnostics and cache follow the texture assigned to a uniform', () => {
  const images = [],
    programs = [],
    released = [];
  const backend = {
    adapter: () => 'Test',
    target_draw: () => true,
    target_buffer() {},
    target_program(...args) {
      programs.push(args);
    },
    target_release(id) {
      released.push(id);
    },
    target_image(id, w, h, flags, data) {
      images.push({ flags, data });
    },
  };
  const passes = new TargetPasses(backend);
  const scene = new T.Scene(),
    camera = new T.PerspectiveCamera();
  camera.position.z = 3;
  const tex = new T.DataTexture(new Uint8Array(16), 2, 2);
  tex.minFilter = T.NearestMipmapNearestFilter;
  const sheet = { value: tex };
  const m = new T.ShaderMaterial({
    uniforms: { sheet },
    vertexShader: 'void main(){gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
    fragmentShader: 'uniform sampler2D sheet;void main(){gl_FragColor=texture2D(sheet,vec2(0.5));}',
  });
  scene.add(new T.Mesh(new T.BoxGeometry(), m));
  const info = { render: { frame: 0 } };
  const draw = () =>
    passes.draw(null, scene, camera, { width: 64, height: 64 }, new T.Color(), info);
  draw();
  draw();
  assert.equal(programs.length, 1);
  assert.equal(images.length, 1);
  tex.mipmaps = [tex.image, { width: 1, height: 1, data: new Uint8Array([0, 255, 0, 255]) }];
  draw();
  draw();
  assert.equal(programs.length, 2);
  assert.ok(released.includes(programs[0][2][0]));
  assert.ok(!released.includes(programs[1][2][0]));
  assert.ok(programs[1].some((s) => typeof s === 'string' && s.includes('tideImplicit')));
  assert.equal(images.length, 2);
  assert.equal(images[1].flags, 128 | 8 | 256 | 512);
  assert.equal(images[1].data.length, 20);
  tex.minFilter = T.LinearMipmapLinearFilter;
  draw();
  assert.equal(programs.length, 2);
  assert.equal(images.length, 3);
  m.fragmentShader =
    'uniform sampler2D sheet;void main(){gl_FragColor=textureLod(sheet,vec2(0.5),1.);}';
  draw();
  assert.equal(programs.length, 3);
  sheet.value = new T.DataTexture(new Uint8Array(16), 2, 2);
  assert.throws(draw, /explicit textureLod needs/);
  sheet.value = tex;
  tex.anisotropy = 2;
  assert.throws(draw, /anisotropy 1/);
  const ids = programs.map(([, , params]) => params[0]);
  const retired = () => released.filter((id) => ids.includes(id));
  assert.deepEqual(retired(), ids.slice(0, 2));
  passes.dispose();
  assert.deepEqual(retired(), ids);
});

test('explicit screen layers preserve aligned uniforms, encode output and reset on clear', () => {
  const submissions = [],
    shaders = [];
  const passes = new TargetPasses({
    adapter: () => 'Test',
    target_draw(id, w, h, commands, data, append) {
      submissions.push({ id, commands, data: data.slice(), append });
      return true;
    },
    target_draw_compact() {
      assert.fail('layer composition must retain complete snapshots');
    },
    target_program(_, fs) {
      shaders.push(fs);
    },
    target_buffer() {},
    target_image() {},
    target_release() {},
  });
  const scene = new T.Scene();
  const camera = new T.PerspectiveCamera(60, 1, 0.1, 10);
  camera.position.z = 3;
  const mesh = new T.Mesh(
    new T.PlaneGeometry(),
    new T.ShaderMaterial({
      vertexShader: 'void main(){gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
      fragmentShader: 'void main(){gl_FragColor=vec4(0.5);\n#include <colorspace_fragment>\n}',
    }),
  );
  scene.add(mesh);
  const info = { render: { frame: 0 } };
  const canvas = { width: 64, height: 64 };
  const clear = new T.Color();
  const draw = () => passes.draw(null, scene, camera, canvas, clear, info, null, true);
  draw();
  mesh.position.x = 0.25;
  draw();
  const [a, b] = submissions;
  assert.ok(!shaders[0].includes('#include'));
  assert.match(shaders[0], /0\.0031308/);
  assert.equal(a.append, false);
  assert.equal(b.append, true);
  assert.deepEqual(b.commands.slice(0, 9), a.commands);
  assert.deepEqual(b.data.slice(0, a.data.length), a.data);
  const offset = b.commands[9 + 7];
  assert.equal(offset % 64, 0);
  assert.equal(b.data[offset + 12], 0.25);
  passes.clear(null, canvas, clear);
  draw();
  assert.equal(submissions.at(-1).append, false);
  assert.equal(submissions.at(-1).commands.length, 9);
});

test('MRT allocates a contiguous group, rolls back incomplete uploads and retires all aliases', async () => {
  const { TargetResources } = await import('../../../packages/three/target-resources.js');
  const released = [], uploaded = [];
  let fail = true;
  const resources = new TargetResources({
    target_image(id, w, h, flags) {
      if (fail && uploaded.length === 1) throw Error('Injected allocation failure');
      uploaded.push({id,flags});
    },
    target_release(id) { released.push(id); },
  });
  const t = new T.WebGLRenderTarget(10, 10, { count: 4, type: T.HalfFloatType });
  assert.throws(() => resources.attachment(t), /Injected/);
  assert.throws(() => resources.sample(t.textures[3]), /before rendering/);
  assert.ok(released.includes(uploaded[0].id));
  fail = false;
  const { id } = resources.attachment(t);
  assert.deepEqual(t.textures.map(v => resources.sample(v)),[id,id+1,id+2,id+3]);
  assert.equal((uploaded.at(-1).flags>>16)&3,3);
  resources.attachment(t);
  assert.equal(uploaded.length,5);
  t.textures[1].generateMipmaps=true;
  t.textures[1].minFilter=T.LinearMipmapLinearFilter;
  resources.attachment(t);
  assert.ok(uploaded.at(-2).flags & (1<<18));
  t.setSize(8, 8);
  for(const texture of t.textures) assert.throws(()=>resources.sample(texture),/before rendering/);
  assert.deepEqual(released.slice(-4),[id,id+1,id+2,id+3]);
  resources.dispose();
});
