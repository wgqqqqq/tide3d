// Exercise the same extraction code as both renderers. No GPU required.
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
    if (name === './three.core.js') return { shortCircuit: true, url: core };
    if (name === './backend.js')
      return {
        shortCircuit: true,
        url: new URL('../../tools/three/native/binding.js', import.meta.url).href,
      };
    return next(name, ctx);
  },
});
const T = await import('./webgpu.js');
const { SceneSync } = await import('./scene.js');
const pixel = (...rgba) => new T.DataTexture(Uint8Array.from(rgba), 1, 1);

function fixture(m) {
  const scene = new T.Scene();
  const mesh = new T.Mesh(new T.PlaneGeometry(), m);
  mesh.receiveShadow = mesh.castShadow = true;
  const sun = new T.DirectionalLight(0xffffff, 1);
  sun.position.set(1, 0, 4);
  sun.castShadow = true;
  scene.add(mesh, sun);
  const camera = new T.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  camera.position.z = 3;
  const sync = new SceneSync();
  const info = { render: { frame: 0 } };
  const frame = { maps: new Set(), base: [], custom: [] };
  const backend = {
    upload(id, data, indices, w, h, image) {
      frame.base.push([...image]);
      frame.vertices = [...data];
    },
    remove() {},
    sync(id, slot, parent, matrices, colors) {
      frame.colors = [...colors];
      return 0;
    },
    render(w, h, view, palette) {
      frame.view = [...view];
      frame.palette = [...palette];
      return true;
    },
    pbr_image(id, w) {
      if (w) frame.maps.add(id);
      else assert.ok(frame.maps.delete(id));
    },
    pbr_maps(id, rough, metal, normal, params) {
      frame.binding = { rough, metal, normal, params };
    },
    environment_image() {},
    environment_light() {},
    draws: () => 1,
    path: () => 'Direct',
    instances: () => 1,
    dispatches: () => 0,
    adapter: () => 'mock',
  };
  const draw = (enabled = true, renderer = null) => {
    sync.draw(
      backend,
      scene,
      camera,
      64,
      64,
      0,
      info,
      { enabled },
      false,
      null,
      0,
      'error',
      null,
      (custom) => {
        frame.custom = custom;
      },
      undefined,
      1,
      false,
      renderer,
    );
    return info.tide;
  };
  return { scene, mesh, draw, frame, sync };
}

test('TSL maps replace dormant inputs and retain shadow flags, tints and texture lifetimes', () => {
  const map = pixel(11, 12, 13, 14);
  const orm = pixel(1, 64, 192, 255);
  const normal = pixel(128, 128, 255, 255);
  const dormant = pixel(20, 21, 22, 23);
  const tint = T.uniform(new T.Color(0.125, 0.25, 0.5));
  const metal = T.uniform(0.25);
  const scale = T.uniform(new T.Vector2(0.5, 0.25));
  const m = new T.MeshStandardNodeMaterial({
    color: 0xff0000,
    map: dormant,
    metalnessMap: dormant,
    roughness: 0.875,
    colorNode: T.texture(map).mul(tint),
    normalNode: T.normalMap(T.texture(normal), scale),
    metalnessNode: metal.mul(T.texture(orm).b),
    roughnessNode: T.texture(orm, T.uv()).g.mul(0.5),
    opacityNode: T.uniform(0.6),
    alphaTest: 0.4,
  });
  const { draw, frame, sync } = fixture(m);
  const first = draw();
  assert.equal(first.nodeSurfaceMeshes, 1);
  assert.equal(first.nodeProgramMeshes, 0);
  assert.equal(first.nodeShaderMeshes, 0);
  assert.equal(frame.custom.length, 0);
  assert.deepEqual(frame.palette.slice(0, 3), [0.125, 0.25, 0.5]);
  assert.deepEqual(frame.colors, [1, 1, 1]);
  assert.equal(frame.palette[3], 3 | 4 | 8 | (102 << 8) | (102 << 16));
  assert.equal(frame.palette[4] % 2, 0.25);
  assert.equal(frame.palette[5], 0.5);
  assert.deepEqual(frame.base, [[11, 12, 13, 14]]);
  assert.equal(frame.maps.size, 2);
  assert.ok(frame.maps.has(frame.binding.rough));
  assert.equal(frame.binding.rough, frame.binding.metal);
  assert.ok(frame.maps.has(frame.binding.normal));
  assert.deepEqual([...frame.binding.params.slice(0, 2)], [0.5, 0.25]);
  tint.value.setRGB(0.5, 0.125, 0.25);
  scale.value.x = 0.75;
  metal.value = 0.875;
  const next = draw();
  assert.equal(next.textureUploads, 0);
  assert.equal(next.geometryUploads, 0);
  assert.equal(frame.palette[4] % 2, 0.875);
  assert.deepEqual(frame.palette.slice(0, 3), [0.5, 0.125, 0.25]);
  assert.equal(frame.binding.params[0], 0.75);
  assert.equal(m.map, dormant);
  assert.equal(m.metalnessMap, dormant);
  assert.equal(m.color.getHex(), 0xff0000);
  assert.equal(m.opacity, 1);
  assert.equal(m.normalScale.x, 1);
  m.colorNode = m.roughnessNode = m.normalNode = m.metalnessNode = m.opacityNode = null;
  assert.equal(draw().nodeSurfaceMeshes, 0);
  assert.deepEqual(frame.base.at(-1), [20, 21, 22, 23]);
  assert.equal(frame.palette[5], 0.875);
  assert.deepEqual(frame.colors, [1, 0, 0]);
  assert.equal(frame.maps.size, 1);
  m.dispose();
  assert.equal(frame.maps.size, 0);
  sync.dispose();
});

test('Phong reuses the lit pipeline across time, shadow variants and a shared graph', () => {
  const phase = T.time.mul(0.5);
  const m = new T.MeshPhongNodeMaterial({
    colorNode: T.mix(T.color(0x000000), T.color(0xffffff), T.oscSine(phase)),
    shininess: 22,
  });
  assert.equal(m.tideNodeSurface(0).color.r, 0);
  assert.equal(m.tideNodeSurface(1).color.r, 1);
  const { scene, mesh, draw, frame, sync } = fixture(m);
  const second = mesh.clone();
  second.castShadow = false;
  scene.add(second, new T.HemisphereLight(), new T.SpotLight());
  assert.equal(draw().nodeSurfaceMeshes, 2);
  assert.equal(frame.palette[3] & 12, 12);
  assert.equal(frame.palette[11] & 12, 8);
  assert.equal(frame.binding.params[59], 23);
  assert.equal(draw(false).materialSlots, 1);
  assert.equal(frame.palette[3] & 12, 0);
  m.shininess = 30;
  draw();
  assert.equal(frame.binding.params[59], 31);
  sync.dispose();
});

test('fragment programs preserve shadows and IBL and update only their uniforms', () => {
  const tint = T.uniform(new T.Color(0.5, 0.2, 0.1));
  const phase = T.fract(T.positionWorld.x.add(T.uv().y)).toVar();
  const m = new T.MeshStandardNodeMaterial({
    colorNode: phase.mix(tint, T.color(0xffffff)),
    metalnessNode: phase.pow2().saturate(),
    roughnessNode: T.texture(pixel(177, 0, 0, 255)).r.sqrt(),
  });
  const { draw, frame, scene, sync } = fixture(m);
  const env = pixel(64, 64, 64, 255);
  env.mapping = T.EquirectangularReflectionMapping;
  scene.environment = env;
  assert.equal(draw().nodeProgramMeshes, 1);
  assert.equal(frame.palette[3] & 12, 12);
  assert.equal(frame.custom.length, 0);
  const start = frame.view.indexOf(16777238);
  assert.ok(start > 0);
  const program = frame.view.slice(start + 6);
  const ops = program.filter((_, i) => i % 6 === 0);
  assert.equal(ops.filter((op) => op === 23).length, 1);
  assert.deepEqual(
    ops.filter((op) => op >= 40),
    [40, 42, 43],
  );
  tint.value.r = 0.75;
  const next = draw();
  assert.equal(next.geometryUploads, 0);
  assert.equal(next.textureUploads, 0);
  const updated = frame.view.slice(start + 6);
  assert.deepEqual(
    updated.filter((x, i) => x !== program[i]),
    [0.75],
  );
  sync.dispose();
});

test('Phong switches from a direct shader to a surface program for shadows', () => {
  const m = new T.MeshPhongNodeMaterial({ colorNode: T.sin(T.positionWorld) });
  const { draw, sync } = fixture(m);
  assert.equal(draw(false).nodeShaderMeshes, 1);
  assert.equal(draw(true).nodeProgramMeshes, 1);
  assert.equal(draw(false).nodeShaderMeshes, 1);
  sync.dispose();
});

test('UV cutouts, vector operations and program size bounds', () => {
  const cutout = T.uv().y.sub(0.5).abs().step(0.075);
  const m = new T.MeshPhongNodeMaterial({
    colorNode: T.texture(pixel(10, 20, 30, 255)).mul(T.vec4(1, 0.2, 0.3, cutout)),
    alphaTest: 0.5,
  });
  const view = m.tideNodeSurface(0);
  assert.ok(view.tideProgram.length);
  assert.equal(view.map, m.colorNode.args[0].value);
  m.colorNode = T.vec3(
    T.fract(T.uv().x),
    T.dot(T.normalWorldGeometry, T.cameraPosition.normalize()),
    T.uv().length(),
  );
  assert.ok(m.tideNodeSurface(0).tideProgram);
  let graph = T.positionWorld;
  for (let i = 0; i < 47; i++) graph = T.sin(graph);
  m.colorNode = graph;
  assert.equal(m.tideNodeSurface(0), null);
});

test('post-light programs preserve shadows and IBL and reject incompatible sampling', () => {
  const m = new T.MeshStandardNodeMaterial({
    colorNode: T.sin(T.positionWorld),
    outputNode: T.output.mul(0.5),
  });
  const { draw, frame, scene, mesh, sync } = fixture(m);
  assert.equal(draw().nodeProgramMeshes, 1);
  assert.equal(draw(false).nodeProgramMeshes, 1);
  assert.equal(frame.custom.length, 0);
  m.outputNode = T.output.mul(T.texture(pixel(55, 0, 0, 255), T.uv().mul(2)));
  assert.throws(() => draw(), /cannot use shadows/);
  assert.equal(draw(false).nodeShaderMeshes, 1);
  assert.match(frame.custom[0].m.fragmentShader, /directLight/);
  mesh.castShadow = mesh.receiveShadow = false;
  const env = pixel(64, 64, 64, 255);
  env.mapping = T.EquirectangularReflectionMapping;
  scene.environment = env;
  assert.throws(() => draw(), /cannot use environment lighting/);
  m.outputNode = T.output.mul(0.5);
  assert.equal(draw().nodeProgramMeshes, 1);
  m.outputNode = null;
  m.colorNode = T.color(0x00ff00);
  assert.equal(draw().nodeSurfaceMeshes, 1);
  m.roughnessNode = T.texture(pixel(255, 0, 0, 255), T.uv().mul(3)).r;
  assert.throws(() => draw(), /cannot use environment lighting/);
  sync.dispose();
});

test('coverage keeps RGBA and alphaMap distinct, and rejects dropped alpha at a cutout edge', () => {
  const rgba = pixel(120, 70, 33, 0);
  const opacity = pixel(0, 210, 0, 255);
  const m = new T.MeshStandardNodeMaterial({
    colorNode: T.texture(rgba).mul(T.vec4(1, 1, 1, 0.5)),
    opacityNode: T.texture(opacity).g.mul(0.75),
  });
  const view = m.tideNodeSurface(0);
  assert.equal(view.map, rgba);
  assert.equal(view.alphaMap, opacity);
  assert.equal(view.opacity, 0.375);
  assert.equal(m.tideNodeSurface(1).opacity, 0.375);
  m.colorNode = T.texture(rgba).rgb;
  assert.ok(m.tideNodeSurface(0));
  m.alphaToCoverage = true;
  assert.equal(m.tideNodeSurface(0), null);
  m.alphaToCoverage = false;
  m.alphaTest = 0.5;
  assert.equal(m.tideNodeSurface(0), null);
  m.colorNode = T.texture(rgba, T.uv());
  assert.ok(m.tideNodeSurface(0));
  rgba.offset.x = 0.125;
  assert.equal(m.tideNodeSurface(0), null);
  m.colorNode = T.texture(rgba);
  assert.equal(m.tideNodeSurface(0).map, rgba);
});

test('local and world MaterialX inputs compile with shared uniforms and separate visibility masks', () => {
  const gain = T.uniform(0.5);
  const turbulence = T.Fn(([position]) => {
    const p = position.toVar();
    const old = p.y;
    p.xz.addAssign(T.uv());
    return T.mx_fractal_noise_vec3(p.mul(2), 3, 2, gain).zzz.mul(0.2).add(old);
  });
  const m = new T.MeshPhongNodeMaterial({
    colorNode: turbulence(T.positionWorld),
    maskNode: T.mx_fractal_noise_float(T.positionLocal.mul(0.1)).x.greaterThan(0),
    maskShadowNode: T.positionLocal.x.lessThan(0.1),
  });
  const { draw, scene, frame, sync } = fixture(m);
  scene.backgroundNode = T.color(0xff2233);
  const codes = () =>
    frame.view.slice(frame.view.indexOf(16777238) + 6).filter((_, i) => i % 6 === 0);
  assert.equal(draw().nodeProgramMeshes, 1);
  for (const id of [2, 35, 36, 37, 38, 39, 40, 44, 45]) assert.ok(codes().includes(id), String(id));
  const before = frame.view;
  gain.value = 0.3;
  draw();
  assert.notDeepEqual(frame.view, before);
  assert.equal(m.clone().maskNode, m.maskNode);
  m.maskShadowNode = null;
  const legacy = m.tideNodeSurface(0, true).tideProgram.filter((_, i) => i % 6 === 0);
  assert.ok(legacy.includes(46) && !legacy.includes(44) && !legacy.includes(45));
  draw();
  assert.ok(codes().includes(44) && !codes().includes(46));
  assert.throws(() => T.mx_fractal_noise_float(T.uv(), 9), /octaves/);
  assert.throws(() => T.positionWorld.toVar().zzz.addAssign(1), /Repeated lanes/);
  sync.dispose();
});

test('pure functions and local assignments lower to explicit standalone fragment code', () => {
  const bands = T.Fn(([coord]) => {
    const p = coord.toVar();
    p.xz.addAssign(T.vec2(0.5, 0.125));
    return p.zzz;
  });
  const material = new T.MeshBasicNodeMaterial({
    colorNode: bands(T.positionLocal),
    maskNode: T.positionLocal.x.greaterThan(-0.2),
  });
  const shader = material.tideNodeShader([], 0);
  assert.match(shader.vertexShader, /vLocal=position/);
  assert.match(shader.fragmentShader, /\.xz/);
  assert.match(shader.fragmentShader, /==0.0\)discard/);
  assert.match(shader.fragmentShader, /\.zzz/);
  material.dispose();
});

test('Physical expressions isolate branch writes and restart registers after lighting', () => {
  const tint = T.color(0x00ff00);
  assert.equal(T.TWO_PI.div(2).args[0].value, 2 * Math.PI);
  const cut = T.Fn(([p, extent]) => {
    const angle = T.atan(p.y, p.x).mod(T.TWO_PI);
    return angle.greaterThan(0).and(angle.lessThan(extent)).not();
  });
  const shade = T.Fn(([color]) => {
    T.If(T.frontFacing.not(), () => {
      T.output.assign(T.vec4(color, 1));
      T.If(T.positionWorld.x.lessThan(0), () => T.output.rgb.mulAssign(0.5));
    });
    return T.output;
  });
  const m = new T.MeshPhysicalNodeMaterial({
    metalness: 0.55,
    maskNode: cut(T.positionLocal.xy, T.uniform(2)),
    outputNode: shade(tint),
  });
  assert.equal(m.isMeshPhysicalMaterial, true);
  assert.equal(m.clone().outputNode, m.outputNode);
  const { draw, frame, sync } = fixture(m);
  assert.equal(draw().nodeProgramMeshes, 1);
  const start = frame.view.indexOf(16777238);
  const [, , n, out] = frame.view.slice(start);
  assert.ok(n > 0 && out > 0);
  const ops = frame.view.slice(start + 6).filter((_, i) => i % 6 === 0);
  assert.ok([51, 55, 54, 44].every((id) => ops.slice(0, n).includes(id)));
  assert.equal(ops.slice(n).filter((op) => op === 53).length, 2);
  assert.ok([50, 54, 48, 49].every((id) => ops.slice(n).includes(id)));
  const initial = frame.view;
  shade(T.color(0xffffff));
  assert.throws(() => T.output.assign(T.vec4(1)), /inside Fn/);
  assert.throws(
    () =>
      T.Fn(() => {
        T.output.assign(T.vec4(0));
        throw Error('invalid body');
      })(),
    /invalid body/,
  );
  draw();
  assert.deepEqual(frame.view, initial);
  tint.value.r = 0.75;
  assert.equal(draw().geometryUploads, 0);
  assert.notDeepEqual(frame.view, initial);
  m.outputNode = T.output;
  draw();
  assert.deepEqual(
    frame.view.slice(start + 6 + n * 6).filter((_, i) => i % 6 === 0),
    [48, 49],
  );
  m.colorNode = T.output.rgb;
  assert.throws(() => draw(), /only be read in outputNode/);
  sync.dispose();
});

test('receiver coordinates never change geometry and must be a world-space vector', () => {
  const amount = T.uniform(0.6);
  const p = T.positionWorld.toVar();
  p.xz.addAssign(T.mx_fractal_noise_vec3(T.positionWorld).xz.mul(amount));
  const m = new T.MeshPhongNodeMaterial({ receivedShadowPositionNode: p });
  const { draw, frame, sync } = fixture(m);
  assert.equal(draw().nodeProgramMeshes, 1);
  assert.equal(frame.view.at(-6), 47);
  const initial = frame.view;
  amount.value = 0;
  assert.equal(draw().geometryUploads, 0);
  assert.notDeepEqual(frame.view, initial);
  m.receivedShadowPositionNode = T.uv();
  assert.throws(() => draw(), /requires a supported surface/);
  m.receivedShadowPositionNode = null;
  assert.equal(draw().nodeProgramMeshes, 0);
  sync.dispose();
});

test('direct output shares live uniform rows with the background and restores the renderer', () => {
  const material = new T.MeshPhongMaterial({ color: 0xff0000 });
  const { scene, draw, frame, sync } = fixture(material);
  scene.background = new T.Color(0x8080ff);
  const renderer = {
    isWebGPURenderer: true,
    getRenderTarget: () => null,
    render: () => {
      renderer.last = draw(false, renderer);
    },
  };
  const factor = T.uniform(0);
  const pipe = new T.DirectRenderPipeline(
    renderer,
    T.vec4(T.saturation(T.output.rgb, factor), T.output.a),
  );
  pipe.render(scene);
  assert.equal(renderer.last.nodeProgramMeshes, 2);
  assert.equal(renderer.tideDirectPipeline, undefined);
  const initial = frame.view;
  const first = initial.indexOf(16777238);
  const next = initial.indexOf(16777238, first + 1);
  assert.equal(initial[first + 2], 0);
  assert.ok(initial[first + 3] > 0);
  assert.deepEqual(initial.slice(next, next + 6), [16777238, 1, 0, 0, 0, 1]);
  assert.equal(draw(false).nodeProgramMeshes, 0);
  factor.value = 1;
  pipe.render(scene);
  assert.notDeepEqual(frame.view, initial);
  pipe.outputNode = T.texture(pixel(1, 2, 3, 4));
  assert.throws(() => pipe.render(scene), /Unsupported DirectRenderPipeline/);
  assert.equal(renderer.tideDirectPipeline, undefined);
  assert.equal(material.outputNode, undefined);
  pipe.dispose();
  sync.dispose();
});

// Evaluate scalar register selections at several live uniform values. The GPU
// fixture covers vector output, interpolated UVs, colors and lighting.
function branchValue(material) {
  const { tideProgram: code, roughness } = material.tideNodeSurface(0);
  if (!code) return roughness;
  const registers = [];
  for (let n = 0; n < code.length; n += 6) {
    const [op, x, y, z] = code.slice(n, n + 4);
    const [a, b, c] = [registers[x], registers[y], registers[z]];
    switch (op) {
      case 0:
        registers.push(x);
        break;
      case 9:
        registers.push(a + b);
        break;
      case 11:
        registers.push(a * b);
        break;
      case 36:
        registers.push(a < b);
        break;
      case 37:
        registers.push(a > b);
        break;
      case 53:
        registers.push(a ? b : c);
        break;
      case 54:
        registers.push(!a);
        break;
      case 55:
        registers.push(a && b);
        break;
      case 56:
        registers.push(a || b);
        break;
      case 58:
        registers.push(a === b);
        break;
      case 59:
        registers.push(a !== b);
        break;
      case 60:
        registers.push(a <= b);
        break;
      case 61:
        registers.push(a >= b);
        break;
      case 42:
        return a;
      default:
        assert.fail('unexpected branch instruction ' + op);
    }
  }
  assert.fail('no roughness result');
}

test('Switch takes the first matching label, even when the selector is assigned', () => {
  const mode = T.uniform(0);
  const label = T.uniform(1);
  const roughnessNode = T.Fn(() => {
    const x = mode.toVar();
    T.Switch(x)
      .Case(-1, label, () => x.assign(0.25))
      .Case(0.25, 1, () => x.assign(0.5))
      .Default(() => x.assign(0.75));
    return x;
  })();
  const m = new T.MeshPhysicalNodeMaterial({ roughnessNode });
  const first = m.tideNodeSurface(0).tideProgram;
  for (const [input, result] of [
    [0, 0.75],
    [1, 0.25],
    [-1, 0.25],
    [0.25, 0.5],
  ]) {
    mode.value = input;
    assert.equal(branchValue(m), result);
  }
  label.value = 0.25;
  assert.equal(branchValue(m), 0.25);
  assert.equal(m.tideNodeSurface(0).tideProgram, first);
  m.dispose();
});

test('Switch inside Loop respects Continue and Break with changing uniforms', () => {
  const pivot = T.uniform(1);
  const roughnessNode = T.Fn(() => {
    const x = T.float(0).toVar();
    T.Loop(3, ({ i }) => {
      T.Switch(i)
        .Case(pivot, () => T.Break())
        .Case(0, () => T.Continue());
      x.addAssign(0.25);
    });
    return x;
  })();
  const m = new T.MeshStandardNodeMaterial({ roughnessNode });
  for (const [input, result] of [
    [0, 0],
    [1, 0],
    [2, 0.25],
    [3, 0.5],
  ]) {
    pivot.value = input;
    assert.equal(branchValue(m), result);
  }
  m.dispose();
});

test('literal comparison folding uses f32 precision and never merges live uniforms', () => {
  const left = T.uniform(1);
  const right = T.uniform(1);
  const roughnessNode = T.Fn(() => {
    const x = T.float(0).toVar();
    T.If(T.equal(1, 1 + 2 ** -26), () => x.assign(0.125));
    T.If(T.notEqual(left, right), () => x.addAssign(0.25));
    T.If(T.lessThanEqual(left, right).and(T.greaterThanEqual(right, 1)), () => x.addAssign(0.5));
    return x;
  })();
  const m = new T.MeshStandardNodeMaterial({ roughnessNode });
  assert.equal(branchValue(m), 0.625);
  assert.equal(
    m.tideNodeSurface(0).tideProgram.some((v, i) => i % 6 === 0 && v === 58),
    false,
  );
  left.value = 2;
  assert.equal(branchValue(m), 0.375);
  right.value = 3;
  assert.equal(branchValue(m), 0.875);
  m.dispose();
});

test('vector predicates select lanes and reduce only declared components on both paths', () => {
  const rgb = T.greaterThanEqual(T.positionWorld, 0).select(0.2, 1);
  const visible = T.all(T.greaterThan(T.uv(), 0)).and(T.any(T.lessThan(T.uv(), 1)));
  const m = new T.MeshStandardNodeMaterial({ colorNode: rgb, maskNode: visible });
  const code = m.tideNodeSurface(0).tideProgram;
  const ops = code.filter((_, i) => i % 6 === 0);
  assert.equal(ops.filter((op) => op === 1).length, 1);
  for (const op of [62, 63]) assert.equal(code[ops.indexOf(op) * 6 + 2], 2);
  assert.ok(ops.includes(64));
  const source = m.tideNodeShader([], 0).fragmentShader;
  assert.match(source, /mix\(vec3\(.*notEqual\(vec3\(greaterThanEqual/);
  assert.match(source, /all\(notEqual\(vec2\(greaterThan/);
  assert.match(source, /any\(notEqual\(vec2\(lessThan/);
  m.maskNode = T.positionWorld.notEqual(0).all();
  m.outputNode = T.select(T.output.equal(0).not(), T.output, T.vec4(0.25));
  const expanded = m.tideNodeSurface(0).tideProgram;
  const wideOps = expanded.filter((_, i) => i % 6 === 0);
  assert.equal(expanded[wideOps.indexOf(62) * 6 + 2], 3);
  assert.equal(wideOps.filter((op) => op === 64).length, 2);
  assert.match(m.tideNodeShader([], 0).fragmentShader, /vec4\(equal\(vec4\(equal\(localNode/);
  for (const invalid of [
    T.uv().select(T.positionWorld, 1),
    T.uv().greaterThanEqual(T.positionWorld),
    T.positionWorld.and(T.frontFacing),
    T.float(1).all(),
  ]) {
    m.colorNode = invalid;
    assert.throws(() => m.tideNodeSurface(0), /expects/);
    assert.throws(() => m.tideNodeShader([], 0), /expects/);
  }
  m.colorNode = rgb;
  m.maskNode = T.uv().greaterThan(0);
  assert.throws(() => m.tideNodeSurface(0), /scalar/);
  assert.throws(() => m.tideNodeShader([], 0), /scalar/);
  m.dispose();
});

test('common expressions share local registers without crossing the lighting boundary', () => {
  const signal = () => T.uv().x.mul(0.25).sin();
  let sum = signal();
  for (let i = 1; i < 16; i++) sum = sum.add(signal());
  const m = new T.MeshPhysicalNodeMaterial({
    colorNode: T.vec3(sum),
    outputNode: T.output.mul(signal()),
  });
  const view = m.tideNodeSurface(0);
  const ops = view.tideProgram.filter((_, i) => i % 6 === 0);
  assert.equal(ops.length - view.tideOutputCount, 21);
  for (const stage of [ops.slice(0, -view.tideOutputCount), ops.slice(-view.tideOutputCount)])
    assert.equal(stage.filter((op) => op === 18).length, 1);
  m.dispose();
});

test('Switch rejects escaped chains, invalid cases and storage writes', () => {
  assert.throws(() => T.Switch(0), /inside Fn/);
  assert.throws(() => T.Fn(() => T.Switch(0).Case(() => {}))(), /at least one/);
  assert.throws(() => T.Fn(() => T.Switch(0).Case(1, 2))(), /callback/);
  assert.throws(() => T.Fn(() => T.Switch(0).Default(() => {}))(), /preceding Case/);
  const m = new T.MeshStandardNodeMaterial({
    colorNode: T.Fn(() => {
      const x = T.vec3(1).toVar();
      T.Switch(T.uv()).Case(0, () => x.assign(T.vec3(0)));
      return x;
    })(),
  });
  assert.throws(() => m.tideNodeSurface(0), /scalar/);
  assert.throws(() => m.tideNodeShader([], 0), /scalar/);
  m.dispose();
  const p = T.instancedArray(4, 'vec3').element(T.instanceIndex);
  assert.throws(() => T.Fn(() => T.Switch(0).Case(1, () => p.assign(T.vec3(1))))(), /Storage/);
  let chain;
  T.Fn(() => {
    chain = T.Switch(0).Case(0, () => {});
    return T.float(1);
  })();
  assert.throws(() => chain.Default(() => {}), /Inactive Switch/);
});

test('If chains preserve the original test and prior writes on both shader paths', () => {
  const source = T.uniform(0);
  const roughnessNode = T.Fn(() => {
    const x = source.toVar();
    T.If(x.lessThan(1), () => {
      x.assign(4);
      x.mulAssign(0.125);
    })
      .ElseIf(x.lessThan(2), () => x.assign(0.25))
      .Else(() => x.assign(0.75));
    return x;
  })();
  const m = new T.MeshStandardNodeMaterial({ roughnessNode });
  assert.equal(branchValue(m), 0.5);
  const first = m.tideNodeSurface(0).tideProgram;
  source.value = 1;
  assert.equal(branchValue(m), 0.25);
  source.value = 2;
  assert.equal(branchValue(m), 0.75);
  assert.equal(m.tideNodeSurface(0).tideProgram, first);
  const basic = new T.MeshBasicNodeMaterial({ colorNode: T.vec3(roughnessNode) });
  assert.match(basic.tideNodeShader([], 0).fragmentShader, /!=0\.0\?/);
  basic.dispose();
  m.dispose();
});

test('Continue skips a later Break, which persists past a changing predicate', () => {
  const skip = T.uniform(0);
  const roughnessNode = T.Fn(() => {
    const x = T.float(0).toVar();
    T.Loop(2, ({ i }) => {
      T.If(i.lessThan(skip), () => T.Continue());
      x.addAssign(0.125);
      T.If(i.lessThan(1), () => T.Break());
      x.addAssign(0.25);
    });
    return x;
  })();
  const m = new T.MeshPhysicalNodeMaterial({ roughnessNode });
  for (const [i, result] of [0.125, 0.375, 0].entries()) {
    skip.value = i;
    assert.equal(branchValue(m), result);
  }
  m.dispose();
});

test('nested loops isolate exit scopes and support named, stepped and reverse ranges', () => {
  const roughnessNode = T.Fn(() => {
    const total = T.float(0).toVar();
    T.Loop({ start: 3 }, ({ i }) => {
      T.Loop({ name: 'j', start: 1, end: 5, condition: '<=', update: 2 }, ({ j }) => {
        total.addAssign(j);
        T.Break();
        total.addAssign(100);
      });
      total.addAssign(i);
    });
    return total.mul(0.125);
  })();
  const m = new T.MeshStandardNodeMaterial({ roughnessNode });
  assert.equal(branchValue(m), 0.75);
  m.dispose();
});

test('invalid control flow fails before drawing, with no escaped branch or local state', () => {
  assert.throws(() => T.Loop(1, () => {}), /inside Fn/);
  assert.throws(() => T.Fn(() => T.Break())(), /inside Loop/);
  assert.throws(() => T.Fn(() => T.Continue())(), /inside Loop/);
  for (const range of [T.uniform(2), { end: T.uniform(2) }, 1.5, { end: 3, update: 0 }])
    assert.throws(() => T.Fn(() => T.Loop(range, () => {}))(), /Loop/);
  const nested = T.Fn(() => T.Loop(4, () => T.Loop(8, () => {})));
  assert.throws(nested, /32 unrolled iterations/);
  const p = T.instancedArray(4, 'vec3').element(T.instanceIndex);
  assert.throws(() => T.Fn(() => T.Loop(1, () => p.assign(T.vec3(0))))(), /Storage writes/);
  const shared = T.float(0.5).toVar();
  const before = shared.args[0];
  let branch;
  const fail = T.Fn(() => {
    branch = T.If(T.frontFacing, () => shared.assign(0));
    T.Loop(1, () => T.Fn(() => T.Break())());
  });
  assert.throws(fail, /inside Loop/);
  assert.equal(shared.args[0], before);
  assert.throws(() => branch.Else(() => {}), /Inactive If/);
  const m = new T.MeshStandardNodeMaterial({
    roughnessNode: T.Fn(() => {
      const x = T.float(0).toVar();
      T.If(T.uv(), () => x.assign(1));
      return x;
    })(),
  });
  assert.throws(() => m.tideNodeSurface(0), /scalar/);
  m.dispose();
});

test('standard vertex and lighting outputs share live registers and preserve geometry', () => {
  const gain = T.uniform(0.5);
  const m = new T.MeshStandardNodeMaterial({
    positionNode: T.positionLocal.add(T.vec3(gain,0,0)),
    worldNormalNode: T.vec3(0,1,0),
    emissiveNode: T.vec3(1,0,0),
    directGainNode: T.vec3(1,1,1),
    indirectGainNode: T.vec3(1,1,1),
    planarReflectionNode: gain,
  });
  const { draw, frame, sync } = fixture(m);
  assert.equal(draw().nodeProgramMeshes, 1);
  const initial = frame.view;
  const ops = initial.slice(initial.indexOf(16777238) + 6).filter((_, i) => i % 6 === 0);
  assert.deepEqual(ops.filter(op=>op>=65), [69,65,66,67,68,70]);
  gain.value = 0.2;
  assert.equal(draw().geometryUploads, 0);
  assert.notDeepEqual(frame.view, initial);
  assert.equal(m.clone().planarReflectionNode, gain);
  m.planarReflectionNode = T.uv();
  assert.throws(() => draw(), /requires a supported surface/);
  m.planarReflectionNode = null;
  m.map = pixel(12,34,56,255);
  m.positionNode = T.texture(m.map).rgb;
  assert.throws(() => draw(), /positionNode cannot sample/);
  assert.throws(() => new T.MeshBasicNodeMaterial({emissiveNode:T.vec3(1)}), /Unsupported/);
  sync.dispose();
});

test('unlit vertex displacement shares the surface path and rejects fragment sampling', () => {
  const step = T.uniform(0.25);
  const material = new T.MeshBasicNodeMaterial({
    positionNode: T.positionLocal.add(T.vec3(0, step, 0)),
  });
  const { draw, frame, sync } = fixture(material);
  assert.equal(draw().nodeProgramMeshes, 1);
  const first = frame.view;
  step.value = 0.5;
  assert.equal(draw().geometryUploads, 0);
  assert.notDeepEqual(frame.view, first);
  assert.equal(material.clone().positionNode, material.positionNode);
  material.map = pixel(90, 18, 28, 255);
  material.positionNode = T.texture(material.map).rgb;
  assert.throws(() => draw(), /positionNode cannot sample/);
  sync.dispose();
});

test('procedural UV0 survives vertex color packing without a texture', () => {
  const material = new T.MeshStandardNodeMaterial({
    vertexColors: true,
    positionNode: T.positionLocal.add(T.vec3(0, T.uv().x, 0)),
  });
  const { mesh, frame, draw, sync } = fixture(material);
  mesh.geometry.setAttribute('color', new T.Float32BufferAttribute(Array(12).fill(0.5), 3));
  const uv = mesh.geometry.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, -0.25, 0.75);
  assert.equal(draw().nodeProgramMeshes, 1);
  assert.deepEqual(frame.vertices.slice(6, 8), [-0.25, 0.75]);
  assert.ok(Math.abs(frame.vertices[3]) >= 2.5);
  assert.equal(draw().geometryUploads, 0);
  material.positionNode = T.positionLocal;
  assert.equal(draw().geometryUploads, 1);
  assert.ok(Math.abs(frame.vertices[3]) < 2.5);
  sync.dispose();
});
