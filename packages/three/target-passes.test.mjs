// Count JS -> host uploads and handle lifetimes, independently of GPU timing.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { resolve } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

const core = pathToFileURL(
  resolve(process.env.THREE_DIR || '../three.js', 'build/three.core.js'),
).href;
registerHooks({
  resolve(name, context, next) {
    return name === './three.core.js' ? { shortCircuit: true, url: core } : next(name, context);
  },
});
const T = await import(core);
const { TargetPasses, readsTarget, requiresScenePass } = await import('./targets.js');
const canvas = { width: 64, height: 64 };
const clear = new T.Color();
const texture = () => new T.DataTexture(new Uint8Array(16), 2, 2);
const surface = () => new T.WebGLRenderTarget(32, 32);

function fixture() {
  const live = new Map(),
    uploads = [],
    edits = [];
  const backend = {
    adapter: () => 'mock',
    target_program(_vs, _fs, [id]) {
      live.set(id, 'program');
    },
    target_buffer(id, data) {
      live.set(id, 'buffer');
      uploads.push({ id, bytes: data.byteLength });
    },
    target_image(id, _width, _height, flags, data) {
      live.set(id, flags & 1 ? 'attachment' : 'texture');
      uploads.push({ id, bytes: data.byteLength });
    },
    target_release(id) {
      assert.ok(live.delete(id), 'unknown or already released handle ' + id);
    },
    target_draw: () => true,
    target_draw_compact(id, _count, changes) {
      if (id) assert.equal(live.get(id), 'attachment');
      edits.push([...changes]);
      return true;
    },
  };
  const passes = new TargetPasses(backend);
  const camera = new T.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  camera.position.z = 3;
  const info = { render: { frame: 0 } };
  function draw(scene, target = null, mixed = null, preserve = false) {
    passes.draw(target, scene, camera, canvas, clear, info, mixed, preserve);
    return info.tide;
  }
  return { passes, draw, live, uploads, edits, backend, camera };
}

test('two targets and a screen share one image across scenes, camera motion and source edits', () => {
  const geometry = new T.PlaneGeometry();
  const scene = (map) => new T.Scene().add(new T.Mesh(geometry, new T.MeshBasicMaterial({ map })));
  const map = texture(),
    copy = map.clone(),
    a = surface(),
    b = surface();
  const left = scene(map),
    right = scene(copy),
    screen = scene(b.texture);
  let stale = [];
  for (let run = 0; run < 2; run++) {
    const { passes, draw, live, uploads, edits, camera } = fixture();
    const frame = () => [draw(left, a), draw(right, b), draw(screen)];
    const cold = frame();
    assert.deepEqual(
      cold.map((p) => p.textureBytes),
      [16, 0, 0],
    );
    assert.deepEqual(
      cold.map((p) => p.geometryBytes),
      [152, 0, 0],
    );
    assert.deepEqual(
      cold.map((p) => p.instanceBytes),
      [64, 0, 0],
    );
    assert.deepEqual(
      cold.map((p) => p.passEdits),
      [1, 1, 1],
    );
    assert.equal(edits[0][10], edits[1][10]);
    assert.equal(live.get(edits[0][10]), 'texture');
    assert.equal(live.get(edits[2][10]), 'attachment');
    assert.equal(live.size, 8); // 2 attachments, 2 programs, 3 buffers, 1 image.
    assert.equal(uploads.length, 6);
    for (const release of stale) release();
    for (let i = 0; i < 12; i++) {
      if (i >= 6) camera.position.x += 0.01;
      for (const p of frame()) {
        assert.equal(p.passEdits, 0);
        assert.equal(p.geometryBytes + p.instanceBytes + p.textureBytes, 0);
        assert.equal(p.transferBytes, p.passBytes);
      }
    }
    assert.equal(uploads.length, 6);
    assert.equal(live.size, 8);
    map.image.data[0]++;
    copy.needsUpdate = true;
    const changed = frame();
    assert.deepEqual(
      changed.map((p) => p.textureUploads),
      [1, 0, 0],
    );
    assert.equal(uploads.length, 7);
    assert.equal(uploads.at(-1).id, edits[0][10]);
    assert.equal(uploads.at(-1).bytes, 16);
    stale = [map, copy, a, b, geometry].flatMap((owner) => owner._listeners.dispose);
    map.dispose();
    assert.equal(live.size, 8);
    assert.equal(draw(right, b).textureUploads, 0);
    copy.dispose();
    assert.equal(live.size, 7);
    assert.ok(!live.has(edits[0][10]));
    passes.dispose();
    passes.dispose();
    assert.equal(live.size, 0);
    for (const owner of [map, copy, a, b, geometry])
      assert.equal(owner._listeners.dispose.length, 0);
  }
});

test('target transparency sorts by group, order, depth and id before splitting both faces', () => {
  const { passes, draw, backend, live } = fixture();
  const programs = new Map();
  const register = backend.target_program;
  backend.target_program = (vs, fs, row) => {
    register(vs, fs, row);
    programs.set(row[0], row[2] & 3);
  };
  let faces;
  backend.target_draw_compact = null;
  backend.target_draw = (_id, _w, _h, rows) => {
    faces = [];
    for (let i = 0; i < rows.length; i += 9) faces.push(programs.get(rows[i]));
    return true;
  };
  const material = new T.MeshBasicMaterial({ transparent: true, side: T.DoubleSide });
  const shader = new T.ShaderMaterial({ transparent: true, side: T.DoubleSide });
  const geometry = new T.PlaneGeometry();
  const near = new T.Mesh(geometry, material);
  const far = new T.Mesh(geometry, shader);
  far.position.z = -2;
  far.scale.x = -1;
  const group = new T.Group().add(far);
  const scene = new T.Scene().add(near, group);
  const target = surface();
  const inspect = (expected) => {
    const state = draw(scene, target);
    assert.deepEqual(faces, expected);
    assert.equal(state.transparentDoublePasses, expected.length - 2);
    assert.equal(state.passDraws, expected.length);
    assert.equal(material.side, T.DoubleSide);
    assert.equal(shader.side, T.DoubleSide);
  };
  const { FrontSide: front, BackSide: back, DoubleSide: both } = T;
  assert.equal(shader.forceSinglePass, true);
  inspect([both, back, front]);
  shader.forceSinglePass = false;
  inspect([front, back, back, front]);
  near.renderOrder = -1;
  inspect([back, front, front, back]);
  group.renderOrder = -2;
  inspect([front, back, back, front]);
  near.renderOrder = group.renderOrder = far.position.z = 0;
  scene.remove(near).add(near);
  inspect([back, front, front, back]);
  material.forceSinglePass = true;
  inspect([both, front, back]);
  backend.target_layer = (id, rows) => backend.target_draw(id, 64, 64, rows);
  const mixed = Object.freeze([Object.freeze({ o: far, m: shader })]);
  assert.equal(draw(scene, target, mixed).transparentDoublePasses, 1);
  assert.deepEqual(faces, [front, back]);
  assert.equal(draw(scene, target, mixed).geometryBytes, 0);
  passes.dispose();
  assert.equal(live.size, 0);
});

test('samplers and manual mips stay independent, returning to a live variant reuses it', () => {
  const { passes, draw, edits, live } = fixture();
  const map = texture(),
    copy = map.clone();
  copy.wrapT = T.RepeatWrapping;
  const geometry = new T.PlaneGeometry();
  const mesh = (map) => new T.Mesh(geometry, new T.MeshBasicMaterial({ map }));
  const scene = new T.Scene().add(mesh(map), mesh(copy));
  assert.equal(draw(scene).textureBytes, 32);
  const [a, b] = [edits[0][10], edits[0][21]];
  assert.notEqual(a, b);
  copy.wrapT = map.wrapT;
  assert.equal(draw(scene).textureBytes, 0);
  assert.equal(edits[1][10], a);
  assert.ok(!live.has(b));
  for (const t of [map, copy]) {
    t.minFilter = T.NearestMipmapNearestFilter;
    t.mipmaps = [t.image, { width: 1, height: 1, data: new Uint8Array(4) }];
  }
  assert.equal(draw(scene).textureBytes, 40);
  assert.notEqual(edits[2][10], edits[2][21]);
  assert.equal(draw(scene).textureBytes, 0);
  assert.ok(!live.has(a));
  passes.dispose();
  assert.equal(live.size, 0);
});

test('clear preserves published counts and failed uploads never become live handles', () => {
  const { passes, draw, live, uploads, backend } = fixture();
  const target = surface();
  const scene = new T.Scene().add(new T.Mesh(new T.PlaneGeometry(), new T.MeshBasicMaterial()));
  const first = draw(scene);
  const snapshot = { ...first };
  passes.clear(target, canvas, clear);
  assert.deepEqual(first, snapshot);
  const upload = backend.target_image;
  backend.target_image = () => {
    throw Error('upload rejected');
  };
  scene.children[0].material.map = texture();
  assert.throws(() => draw(scene), /upload rejected/);
  backend.target_image = upload;
  assert.equal(draw(scene).textureBytes, 16);
  assert.equal(uploads.at(-1).bytes, 16);
  passes.dispose();
  assert.equal(live.size, 0);
});

test('a mixed shader layer counts transfers without repeating scene transforms', () => {
  const { passes, draw, backend } = fixture();
  const m = new T.MeshBasicMaterial(),
    o = new T.Mesh(new T.PlaneGeometry(), m);
  const scene = new T.Scene().add(o);
  backend.target_layer = () => {};
  const layer = () => draw(scene, null, [{ o, m }]);
  const first = layer();
  assert.equal(first.transferBytes, first.passBytes + 152 + 64);
  const next = layer();
  assert.equal(next.transferBytes, next.passBytes);
  passes.dispose();
});

test('raw ES attributes and built-in matrices map to a single set of host bindings', async () => {
  const { translateProgram } = await import('./target-shaders.js');
  const m = new T.RawShaderMaterial({
    vertexShader: `
      precision mediump int;
      attribute vec3 position;
      attribute vec4 color;
      uniform mat4 projectionMatrix, modelViewMatrix;
      varying vec4 v;
      void main(){ v=color; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }
    `,
    fragmentShader: 'varying vec4 v;uniform float offset;void main(){gl_FragColor=v+offset;}',
  });
  const mesh = new T.Mesh(new T.BufferGeometry(), m);
  const compile = () => translateProgram(m, mesh, [], true);
  const p = compile();
  assert.deepEqual(p.names, ['position', 'normal', 'uv', 'color']);
  assert.deepEqual(p.widths, [3, 3, 2, 4]);
  assert.deepEqual([...p.uniforms.keys()], ['offset']);
  assert.doesNotMatch(p.vertex, /precision|attribute vec/);
  assert.match(p.vertex, /layout\(location=3\) in vec4 color/);
  const vertex = m.vertexShader;
  m.vertexShader = vertex.replace('mat4', 'mat3');
  assert.throws(compile, /uniform mat4 projectionMatrix/);
  m.vertexShader = vertex.replace('attribute vec3 position;', '');
  assert.throws(compile, /RawShaderMaterial requires attribute vec3 position/);
});

test('pass selection stops on a positive match and rechecks live inputs on the next draw', () => {
  const g = new T.PlaneGeometry();
  const lit = new T.Mesh(g, new T.MeshStandardMaterial());
  const basic = new T.MeshBasicMaterial();
  const group = new T.Group().add(lit);
  const custom = new T.Group();
  let visits = 0;
  custom.traverseVisible = (visit) => { visits++; visit({ material: basic, isMesh: true }); };
  const scene = new T.Scene().add(group, custom);
  assert.equal(requiresScenePass(scene), true);
  assert.equal(visits, 0);
  group.visible = false;
  assert.equal(requiresScenePass(scene), false);
  assert.equal(visits, 1);
  basic.wireframe = true;
  assert.equal(requiresScenePass(scene), true);
  basic.wireframe = false;
  group.visible = true;
  scene.overrideMaterial = basic;
  assert.equal(requiresScenePass(scene), false);
  scene.overrideMaterial = null;
  assert.equal(requiresScenePass(scene), true);
  lit.material = new T.ShaderMaterial({ uniforms: { image: { value: surface().texture } } });
  assert.equal(readsTarget(scene), true);
  lit.material.uniforms.image.value = null;
  assert.equal(readsTarget(scene), false);
  basic.map = surface().texture;
  assert.equal(readsTarget(scene), true);
});

test('standalone matrix preparation publishes in place before live uniforms and honors overrides', () => {
  const { backend, draw, camera, passes } = fixture();
  const material = new T.ShaderMaterial({
    uniforms: {
      positionX: { get value() { return mesh.modelViewMatrix.elements[12]; } },
    },
    fragmentShader: 'uniform float positionX; void main(){gl_FragColor=vec4(positionX);}',
  });
  const mesh = new T.Mesh(new T.PlaneGeometry(), material);
  mesh.frustumCulled = false;
  const scene = new T.Scene().add(mesh);
  const mv = mesh.modelViewMatrix.elements, normal = mesh.normalMatrix.elements;
  let values, cameraCalls = 0;
  backend.target_camera = (camera, update) => {
    cameraCalls++;
    update.call(camera);
    return false;
  };
  backend.target_matrices = (view, model, dst, n) => {
    assert.equal(dst, mv);
    assert.equal(n, normal);
    const v = new T.Matrix4().fromArray(view), m = new T.Matrix4().fromArray(model);
    const result = v.multiply(m);
    result.toArray(dst);
    new T.Matrix3().getNormalMatrix(result).toArray(n);
    return Float32Array.from([...model, ...dst, ...n]);
  };
  backend.target_draw_compact = (_id, _count, _edits, packet) => {
    values = packet.slice();
    return true;
  };
  mesh.position.x = 1.0000000001;
  assert.equal(draw(scene).passNativeMatrices, 1);
  assert.equal(mv[12], mesh.position.x);
  assert.equal(values[81], 1);
  mv.fill(99);
  normal.fill(99);
  camera.position.x = 2;
  mesh.scale.y = 0;
  assert.equal(draw(scene).passNativeMatrices, 1);
  assert.equal(mv[12], mesh.position.x - 2);
  assert.equal(values[81], -1);
  assert.ok(normal.every((v) => v === 0));
  assert.equal(cameraCalls, 2);
  const child = new T.Group();
  camera.add(child);
  child.position.x = 3;
  let normalCalls = 0;
  mesh.normalMatrix.getNormalMatrix = function (matrix) {
    normalCalls++;
    return T.Matrix3.prototype.getNormalMatrix.call(this, matrix);
  };
  assert.equal(draw(scene).passNativeMatrices, 0);
  assert.equal(normalCalls, 1);
  assert.equal(child.matrixWorld.elements[12], 5);
  camera.remove(child);
  camera.matrixAutoUpdate = false;
  camera.matrix.makeTranslation(4, 0, 0);
  camera.matrixWorldNeedsUpdate = true;
  draw(scene);
  assert.equal(values[81], -3);
  camera.matrixAutoUpdate = true;
  camera.updateMatrixWorld = () => camera.matrixWorldInverse.makeTranslation(-6, 0, 0);
  draw(scene);
  assert.equal(values[81], -5);
  assert.equal(cameraCalls, 2);
  passes.dispose();
});

test('unculled transparent passes still sort with the current camera and can resume culling', () => {
  const { backend, draw, camera, passes } = fixture();
  const mat = new T.MeshBasicMaterial({ transparent: true });
  const a = new T.Mesh(new T.PlaneGeometry(), mat);
  const b = new T.Mesh(a.geometry, mat);
  a.frustumCulled = b.frustumCulled = false;
  a.position.z = -1;
  b.position.z = 1;
  const scene = new T.Scene().add(b, a);
  let first;
  backend.target_draw_compact = (_id, _count, _edits, packet) => {
    first = packet[40 + 14];
    return true;
  };
  assert.equal(draw(scene).passFrustumSkips, 1);
  assert.equal(first, -1);
  camera.rotation.y = Math.PI;
  assert.equal(draw(scene).passFrustumSkips, 1);
  assert.equal(first, 1);
  a.frustumCulled = true;
  const state = draw(scene);
  assert.equal(state.passFrustumSkips, 0);
  assert.equal(state.culled, 1);
  assert.equal(state.passDraws, 1);
  passes.dispose();
});

test('private clip filters send live user slots only and fall back for overlays or shader edits', () => {
  const { backend, draw, camera, passes } = fixture();
  const target = surface();
  const material = new T.ShaderMaterial({
    uniforms: { gain: { value: 0.25 } },
    vertexShader: 'void main(){gl_Position=vec4(position.xy,0.,1.);}',
    fragmentShader: 'uniform float gain; void main(){gl_FragColor=vec4(gain);}',
  });
  const mesh = new T.Mesh(new T.PlaneGeometry(), material);
  mesh.frustumCulled = false;
  const scene = new T.Scene().add(mesh);
  scene[Symbol.for('tide3d.clipFilter')] = {
    mesh, vertex: material.vertexShader, fragment: material.fragmentShader,
  };
  const packets = [];
  backend.target_draw_clip = (id, count, edits, values) => {
    assert.ok(id);
    assert.equal(count, 1);
    packets.push([...values]);
    return true;
  };
  draw(scene, target);
  material.uniforms.gain.value = 0.5;
  camera.position.x = 2;
  const second = draw(scene, target);
  assert.equal(second.passBytes, 32);
  assert.deepEqual(packets.map((v) => v[4]), [0.25, 0.5]);
  const overlay = new T.Group();
  scene.add(overlay);
  assert.ok(draw(scene, target).passBytes > 32);
  overlay.removeFromParent();
  material.vertexShader += ' ';
  assert.ok(draw(scene, target).passBytes > 32);
  assert.equal(packets.length, 2);
  passes.dispose();
});

test('Web private filters keep aligned live slots without traversing a camera or scene', () => {
  const { backend, draw, camera, passes } = fixture();
  delete backend.target_draw_compact;
  const target = surface();
  const material = new T.ShaderMaterial({
    uniforms: { gain: { value: 0.25 } },
    vertexShader: 'void main(){gl_Position=vec4(position.xy,0.,1.);}',
    fragmentShader: 'uniform float gain; void main(){gl_FragColor=vec4(gain);}',
  });
  const mesh = new T.Mesh(new T.PlaneGeometry(), material);
  mesh.frustumCulled = false;
  const scene = new T.Scene().add(mesh);
  scene[Symbol.for('tide3d.clipFilter')] = {
    mesh, vertex: material.vertexShader, fragment: material.fragmentShader,
  };
  let packet;
  backend.target_draw = (_id, _width, _height, _words, values) => {
    packet = values.slice();
    return true;
  };
  camera.position.x = 7;
  mesh.position.x = 8;
  draw(scene, target);
  assert.equal(camera.matrixWorld.elements[12], 0);
  assert.equal(mesh.matrixWorld.elements[12], 0);
  assert.deepEqual([...packet.slice(64, 80)], new T.Matrix4().elements);
  assert.equal(packet[148], 0.25);
  material.uniforms.gain.value = 0.5;
  draw(scene, target);
  assert.equal(packet[148], 0.5);
  mesh.geometry.setDrawRange(0, 0);
  draw(scene, target);
  assert.equal(packet.length, 4);
  mesh.geometry.setDrawRange(0, 6);
  material.vertexShader += ' ';
  draw(scene, target);
  assert.equal(packet[76], 8);
  assert.equal(camera.matrixWorld.elements[12], 7);
  passes.dispose();
});

test('resident pixel patches require an adjacent source revision and survive a failed submission', () => {
  const { draw, backend, passes } = fixture();
  const map = texture();
  const scene = new T.Scene().add(new T.Mesh(new T.PlaneGeometry(), new T.MeshBasicMaterial({ map })));
  const edits = [];
  backend.target_image_patch = (id, x, y, w, words) => {
    edits.push([x, y, w, ...words]);
    if (edits.length === 1) throw Error('patch failed');
  };
  const revise = () => {
    map.needsUpdate = true;
    map[Symbol.for('tide3d.rgbaPatch')] = {
      version: map.source.version, image: map.image, x: 1, y: 0, width: 1,
      pixels: new Uint32Array([map.source.version]),
    };
  };
  revise();
  assert.equal(draw(scene).textureBytes, 16);
  revise();
  assert.throws(() => draw(scene), /patch failed/);
  const changed = draw(scene);
  assert.equal(changed.textureBytes, 4);
  assert.equal(changed.texturePatchBytes, 4);
  assert.equal(changed.texturePatchUploads, 1);
  assert.deepEqual(edits, Array(2).fill([1, 0, 1, map.source.version]));
  assert.equal(draw(scene).textureBytes, 0);
  revise();
  revise();
  assert.equal(draw(scene).textureBytes, 16);
  revise();
  map.needsUpdate = true;
  assert.equal(draw(scene).textureBytes, 16);
  revise();
  map.dispose();
  assert.equal(draw(scene).textureBytes, 16);
  assert.equal(edits.length, 2);
  passes.dispose();
});

test('compact overlays publish matrices in draw order and keep uniforms live across retries', () => {
  const { backend, draw, passes, live } = fixture();
  const geometry = new T.PlaneGeometry();
  const panel = new T.Mesh(geometry, new T.MeshBasicMaterial({ map: texture(), transparent: true }));
  let x = 4;
  const effect = new T.Mesh(geometry, new T.ShaderMaterial({
    fragmentShader: 'uniform float gain; void main(){gl_FragColor=vec4(gain);}',
    uniforms: {
      gain: {
        get value() {
          panel.matrixWorld.elements[12] = x;
          panel.material.opacity = x / 16;
          panel.material.color.r = x / 8;
          return effect.modelViewMatrix.elements[12];
        },
      },
    },
  }));
  effect.position.x = 3;
  panel.frustumCulled = effect.frustumCulled = false;
  const scene = new T.Scene().add(panel, effect);
  const seen = [];
  backend.target_matrices = (view, model, mv, normal) => {
    seen.push(model[12]);
    const result = new T.Matrix4().fromArray(view).multiply(new T.Matrix4().fromArray(model));
    result.toArray(mv);
    new T.Matrix3().getNormalMatrix(result).toArray(normal);
    return Float32Array.from([...model, ...mv, ...normal]);
  };
  let packet, edits, reject = false;
  backend.target_draw_compact = (_id, count, changes, values) => {
    assert.equal(count, 2);
    packet = values.slice();
    edits = changes.length;
    return !reject;
  };
  const first = draw(scene);
  assert.equal(first.passNativeMatrices, 2);
  assert.deepEqual(seen, [3, 4]);
  assert.equal(packet[81], 3);
  const second = 40 + 41 + 4;
  assert.equal(packet[second + 12], 4);
  assert.equal(packet[second + 41], 0.5);
  assert.equal(packet[second + 45], 0.25);
  x = 6;
  reject = true;
  draw(scene);
  assert.equal(edits, 0);
  reject = false;
  assert.equal(draw(scene).passEdits, 2);
  assert.equal(packet[second + 12], 6);
  assert.equal(packet[second + 41], 0.75);
  assert.equal(packet[second + 45], 0.375);
  const set = panel.normalMatrix.set;
  let called = 0;
  panel.normalMatrix.set = function (...values) {
    called++;
    return set.apply(this, values);
  };
  assert.equal(draw(scene).passNativeMatrices, 1);
  assert.equal(called, 1);
  delete panel.normalMatrix.set;
  const next = Array(9).fill(99), prev = Array(9).fill(77);
  x = 7;
  Object.defineProperty(panel.normalMatrix, 'elements', {
    configurable: true,
    get() { return panel.modelViewMatrix.elements[12] === x ? next : prev; },
  });
  assert.equal(draw(scene).passNativeMatrices, 1);
  assert.deepEqual(next, new T.Matrix3().elements);
  assert.deepEqual(prev, Array(9).fill(77));
  Object.defineProperty(panel.normalMatrix, 'elements', {
    configurable: true, writable: true, value: new Float64Array(9),
  });
  assert.equal(draw(scene).passNativeMatrices, 1);
  const reference = packet;
  backend.target_matrices = null;
  assert.equal(draw(scene).passNativeMatrices, 0);
  assert.deepEqual(packet, reference);
  passes.dispose();
  assert.equal(live.size, 0);
});

test('basic source variants track coverage, display conversion and map changes', () => {
  const { draw, backend, passes, live } = fixture();
  const source = texture();
  source.colorSpace = T.SRGBColorSpace;
  const m = new T.MeshBasicMaterial({ map: source, toneMapped: false });
  const scene = new T.Scene().add(new T.Mesh(new T.PlaneGeometry(), m));
  const register = backend.target_program;
  let fragment;
  backend.target_program = (vertex, source, layout) => {
    register(vertex, source, layout);
    fragment = source;
  };
  draw(scene);
  assert.match(fragment, /1\.055/);
  m.toneMapped = true;
  draw(scene);
  assert.doesNotMatch(fragment, /1\.055/);
  m.alphaTest = 0.5;
  const target = surface();
  target.samples = 4;
  draw(scene, target);
  assert.match(fragment, /discard/);
  assert.doesNotMatch(fragment, /fwidth/);
  m.alphaToCoverage = true;
  draw(scene, target);
  assert.match(fragment, /fwidth/);
  m.map = null;
  m.premultipliedAlpha = true;
  draw(scene);
  assert.match(fragment, /pixel\.rgb\*=pixel\.a/);
  assert.doesNotMatch(fragment, /sampler2D/);
  passes.dispose();
  assert.equal(live.size, 0);
});

test('a compact sampler edit preserves earlier handles and the next pass needs no edits', () => {
  const { draw, edits, passes } = fixture();
  const first = texture(), second = texture(), third = texture();
  const material = new T.ShaderMaterial({
    uniforms: { base: { value: first }, detail: { value: second } },
    vertexShader: 'void main(){gl_Position=vec4(position,1.0);}',
    fragmentShader: `
      uniform sampler2D base;
      uniform sampler2D detail;
      void main(){gl_FragColor=texture2D(base,vec2(0.5))+texture2D(detail,vec2(0.5));}
    `,
  });
  const scene = new T.Scene().add(new T.Mesh(new T.PlaneGeometry(), material));
  draw(scene);
  draw(scene);
  material.uniforms.detail.value = third;
  draw(scene);
  draw(scene);
  assert.equal(edits[0].length, 12);
  assert.deepEqual(edits[0].slice(0, -1), edits[2].slice(0, -1));
  assert.notEqual(edits[0].at(-1), edits[2].at(-1));
  assert.deepEqual(edits[1], []);
  assert.deepEqual(edits[3], []);
  passes.dispose();
});

test('native filters replay the pass while honoring live values, bindings, retries and resize', () => {
  const { backend, draw, passes } = fixture();
  const target = surface();
  const source = texture(), replacement = texture();
  let gain = 0, reads = 0;
  const material = new T.ShaderMaterial({
    uniforms: {
      gain: { get value() { ++reads; return gain; } },
      imageMap: { value: source },
    },
    vertexShader: 'void main(){gl_Position=vec4(position.xy,0.,1.);}',
    fragmentShader: `
      uniform float gain;
      uniform sampler2D imageMap;
      void main(){gl_FragColor=texture2D(imageMap, vec2(0.5))*gain;}
    `,
  });
  const mesh = new T.Mesh(new T.PlaneGeometry(), material);
  mesh.frustumCulled = false;
  const scene = new T.Scene().add(mesh);
  scene[Symbol.for('tide3d.clipFilter')] = {
    mesh, vertex: material.vertexShader, fragment: material.fragmentShader,
  };
  const packets = [], replays = [];
  let accept = true;
  backend.target_draw_clip = (id, count, edits, values) => {
    packets.push({ id, count, edits, values: values.slice() });
    return true;
  };
  backend.target_replay_clip = (id) => {
    replays.push(id);
    return accept;
  };
  const render = () => draw(scene, target);
  assert.equal(render().passEdits, 1);
  const first = packets[0];
  const count = reads;
  const stable = render();
  assert.ok(reads > count);
  assert.equal(stable.passBytes, 0);
  assert.equal(stable.passDraws, 1);
  assert.deepEqual(replays, [first.id]);
  gain = -0;
  assert.equal(render().passBytes, 32);
  assert.ok(Object.is(packets.at(-1).values[4], -0));
  source.needsUpdate = true;
  const uploaded = render();
  assert.ok(uploaded.textureBytes > 0);
  assert.equal(uploaded.passBytes, 0);
  material.uniforms.imageMap.value = replacement;
  assert.equal(render().passEdits, 1);
  assert.notEqual(first.edits.at(-1), packets.at(-1).edits.at(-1));
  accept = false;
  const calls = packets.length;
  render();
  assert.equal(packets.length, calls);
  accept = true;
  assert.equal(render().passEdits, 1);
  assert.equal(render().passBytes, 0);
  const overlay = new T.Group();
  scene.add(overlay);
  assert.ok(render().passBytes > 32);
  overlay.removeFromParent();
  assert.equal(render().passBytes, 32);
  assert.equal(render().passBytes, 0);
  target.setSize(16, 16);
  assert.equal(render().passEdits, 1);
  assert.notEqual(first.id, packets.at(-1).id);
  material.uniforms.imageMap.value = target.texture;
  assert.throws(render, /feedback loop/);
  passes.dispose();
});

test('standalone Web texture patches respect layer boundaries and retry failed uploads', () => {
  const { backend, draw, passes } = fixture();
  delete backend.target_draw_compact;
  backend.target_layer = () => {};
  const map = texture(), material = new T.MeshBasicMaterial({ map });
  const mesh = new T.Mesh(new T.PlaneGeometry(), material);
  const scene = new T.Scene().add(mesh);
  let attempts = 0;
  backend.target_image_patch = (_id, x, y, w, words) => {
    assert.deepEqual([x, y, w, ...words], [0, 1, 1, map.source.version]);
    if (++attempts === 1) throw Error('rejected texture prefix');
  };
  const change = () => {
    map.needsUpdate = true;
    map[Symbol.for('tide3d.rgbaPatch')] = {
      version: map.source.version, image: map.image, x: 0, y: 1, width: 1,
      pixels: new Uint32Array([map.source.version]),
    };
  };
  assert.equal(draw(scene).textureBytes, 16);
  change();
  assert.throws(() => draw(scene), /rejected texture prefix/);
  assert.equal(draw(scene).texturePatchBytes, 4);
  assert.equal(draw(scene).textureBytes, 0);
  change();
  assert.equal(draw(scene, null, [{ o: mesh, m: material }]).textureBytes, 16);
  change();
  assert.equal(draw(scene, null, null, true).textureBytes, 16);
  change();
  assert.equal(draw(scene).texturePatchBytes, 4);
  change();
  change();
  assert.equal(draw(scene).textureBytes, 16);
  assert.equal(attempts, 3);
  passes.dispose();
});

test('alternating filters keep two slots per attachment through eviction and rejection', () => {
  const target = surface();
  const filter = () => {
    const material = new T.ShaderMaterial({
      uniforms: { gain: { value: 1 } },
      vertexShader: 'void main(){gl_Position=vec4(position.xy,0.,1.);}',
      fragmentShader: 'uniform float gain; void main(){gl_FragColor=vec4(gain);}',
    });
    const mesh = new T.Mesh(new T.PlaneGeometry(), material);
    mesh.frustumCulled = false;
    const scene = new T.Scene().add(mesh);
    scene[Symbol.for('tide3d.clipFilter')] = {
      mesh, vertex: material.vertexShader, fragment: material.fragmentShader,
    };
    return scene;
  };
  const a = filter(), b = filter(), c = filter();
  for (let i = 0; i < 2; ++i) {
    const { draw, backend, passes } = fixture();
    const slots = [];
    let accept = true;
    backend.target_draw_clip = (_id, _count, _edits, _values, slot) => {
      slots.push(slot);
      return true;
    };
    backend.target_replay_clip = (_id, slot) => {
      slots.push(slot);
      return accept;
    };
    assert.equal(draw(a, target).passEdits, 1);
    assert.equal(draw(b, target).passEdits, 1);
    assert.equal(draw(a, target).passBytes, 0);
    assert.equal(draw(b, target).passBytes, 0);
    assert.deepEqual(slots, [false, true, false, true]);
    b.children[0].material.uniforms.gain.value++;
    assert.equal(draw(b, target).passBytes, 32);
    assert.equal(draw(c, target).passEdits, 1);
    assert.equal(draw(b, target).passBytes, 0);
    assert.equal(draw(a, target).passEdits, 1);
    accept = false;
    draw(b, target);
    accept = true;
    assert.equal(draw(a, target).passEdits, 1);
    assert.equal(draw(b, target).passEdits, 1);
    passes.dispose();
  }
});
