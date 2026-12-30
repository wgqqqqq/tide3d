import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import * as T from '../../target/tide3d-three/index.js';

const hook = registerHooks({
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
  BokehPass,
  AfterimagePass,
  EffectComposer,
  RenderPass,
  UnrealBloomPass,
  OutputPass,
  FXAAPass,
  ShaderPass,
} = await import('./composer.js');
hook.deregister();

test('composer preserves linear targets, reuses buffers, and restores canvas after errors', () => {
  const scene = new T.Scene(),
    camera = new T.PerspectiveCamera();
  const draws = [];
  let target = null,
    w = 79,
    h = 51;
  const renderer = {
    getDrawingBufferSize: (size) => size.set(w, h),
    getRenderTarget: () => target,
    setRenderTarget(t) {
      target = t;
    },
    render(s, c) {
      if (s === scene) assert.equal(c, camera);
      draws.push({ target, s });
    },
  };
  const chain = new EffectComposer(renderer);
  assert.throws(() => chain.addPass({}), /Unsupported/);
  chain.addPass(new RenderPass(scene, camera));
  assert.throws(() => chain.render(), /Expected/);
  const glow = new UnrealBloomPass(new T.Vector2(), 1, 0.5, 0);
  chain.addPass(glow);
  chain.addPass(new OutputPass());
  chain.render();
  assert.equal(draws[0].s, scene);
  assert.deepEqual(
    draws.slice(0, -1).map((d) => d.target.width),
    [79, 40, 40, 40, 20, 20, 10, 10, 5, 5, 3, 3, 40],
  );
  assert(draws.slice(0, -1).every((d) => d.target.texture.type === T.HalfFloatType));
  assert.equal(draws.at(-1).target, null);
  const resolve = draws.at(-1).s.children[0].material.uniforms;
  assert.equal(draws[12].target, draws[2].target);
  assert.equal(resolve.glow.value, draws[12].target.texture);
  assert.equal(resolve.imageMap.value, draws[0].target.texture);
  assert.equal(resolve.encodeOutput.value, 1);
  const uniforms = draws.at(-2).s.children[0].material.uniforms;
  for (let i = 0; i < 5; i++) {
    assert.equal(uniforms['mip' + i].value, draws[3 + 2 * i].target.texture);
    assert(uniforms['gain' + i].value.toArray().every((v) => Math.abs(v - 1.8) < 1e-6));
    for (const draw of draws.slice(2 + 2 * i, 4 + 2 * i))
      assert.equal(draw.s.children[0].material.uniforms.radius.value, 6 + 4 * i);
  }
  glow.bloomTintColors[1].set(0.25, 0.5, 1);
  renderer.toneMapping = T.NeutralToneMapping;
  renderer.toneMappingExposure = 0.75;
  w = h = 32;
  chain.setSize(w, h);
  chain.render();
  assert.equal(draws[11].target.height, 1);
  assert.equal(resolve.displayExposure.value, -2.75);
  assert.deepEqual(
    uniforms.gain1.value.toArray().map((v) => +v.toFixed(3)),
    [0.45, 0.9, 1.8],
  );
  assert.equal(uniforms.gain0.value.x, uniforms.gain0.value.z);
  assert.equal(glow.resolution.x, 32);
  glow.enabled = false;
  chain.setSize(w, h);
  chain.render();
  assert.equal(draws[0].target, draws[14].target);
  assert.equal(draws.length, 30); // disabled bloom submits no passes
  const error = Error('invalid shader');
  renderer.render = () => {
    throw error;
  };
  assert.throws(() => chain.render(), error);
  assert.equal(target, null);
  chain.dispose();
  chain.dispose();
});

test('ordered color passes ping-pong, preserve owner target and encode only at OutputPass', () => {
  const prior = new T.WebGLRenderTarget(1, 1);
  let target = prior;
  const draws = [];
  const renderer = {
    getRenderTarget: () => target,
    setRenderTarget: (t) => {
      target = t;
    },
    render(s) {
      const mat = s.children[0]?.material;
      draws.push([target, mat?.uniforms.tDiffuse.value, mat]);
    },
  };
  const composer = new EffectComposer(
    renderer,
    new T.WebGLRenderTarget(48, 28, { type: T.HalfFloatType, depthTexture: new T.DepthTexture() }),
  );
  const copy = {
    uniforms: { tDiffuse: { value: null }, tint: { value: new T.Color() } },
    fragmentShader:
      'uniform sampler2D tDiffuse; varying vec2 vUv; void main(){gl_FragColor=texture2D(tDiffuse,vUv);}',
  };
  const a = new ShaderPass(copy),
    b = new ShaderPass(copy),
    out = new OutputPass(),
    aa = new FXAAPass();
  assert.notEqual(a.uniforms.tint.value, b.uniforms.tint.value);
  composer.addPass(new RenderPass(new T.Scene(), new T.PerspectiveCamera()));
  composer.addPass(b);
  composer.insertPass(a, 1);
  composer.addPass(out);
  composer.addPass(aa);
  composer.render();
  assert.deepEqual(
    draws.map((x) => x[2]),
    [undefined, a.material, b.material, out.material, aa.material],
  );
  assert.equal(target, prior);
  assert.equal(draws.at(-1)[0], null);
  for (let i = 1; i < 5; i++) {
    assert.equal(draws[i][1], draws[i - 1][0].texture);
    assert.notEqual(draws[i][0], draws[i - 1][0]);
  }
  assert.equal(draws[0][0], draws[2][0]);
  composer.setSize(100, 50);
  assert.deepEqual(aa.uniforms.resolution.value.toArray(), [0.01, 0.02]);
  composer.removePass(out);
  composer.renderToScreen = false;
  draws.length = 0;
  composer.render();
  assert.equal(composer.readBuffer, draws.at(-1)[0]);
  assert.equal(target, prior);
  assert.throws(
    () => new ShaderPass({ ...copy, uniforms: { ...copy.uniforms, tDepth: { value: null } } }),
    /depth/,
  );
  composer.dispose();
  for (const pass of [a, b, out, aa]) pass.dispose();
});

test('temporal pass uses independent histories and invalidates on resize or reset', () => {
  const pass = new AfterimagePass(0.8);
  assert.equal(pass.uniforms.damp.value, 0.8);
  assert.throws(() => {
    pass.damp = 1.1;
  }, RangeError);
  const draws = [];
  let target = null;
  const renderer = {
    getRenderTarget: () => target,
    setRenderTarget: (t) => {
      target = t;
    },
    render(scene) {
      const m = scene.children[0]?.material;
      if (m !== pass.material) return;
      draws.push([target, m.uniforms.tOld.value, m.uniforms.tNew.value]);
    },
  };
  const chain = new EffectComposer(renderer, new T.WebGLRenderTarget(32, 24));
  chain.addPass(new RenderPass(new T.Scene(), new T.PerspectiveCamera()));
  chain.addPass(pass);
  chain.addPass(new OutputPass());
  for (let i = 0; i < 3; i++) chain.render();
  assert.equal(draws[0][1], draws[0][2]);
  assert.equal(draws[0][0], draws[2][0]);
  for (const i of [1, 2]) {
    assert.equal(draws[i][1], draws[i - 1][0].texture);
    assert.notEqual(draws[i][1], draws[i][0].texture);
    assert.notEqual(draws[i][2], draws[i][0].texture);
  }
  assert.equal(target, null);
  chain.setSize(80, 60);
  chain.render();
  assert.equal(draws[3][0].width, 80);
  assert.equal(draws[3][1], draws[3][2]);
  pass.reset();
  chain.render();
  assert.equal(draws[4][1], draws[4][2]);
  let released = 0;
  for (const [t] of draws.slice(0, 2)) t.addEventListener('dispose', () => released++);
  pass.dispose();
  assert.equal(released, 2);
  chain.dispose();
});

test('Bokeh uses linear depth for the matching camera and restores target flags', () => {
  const scene = new T.Scene(),
    camera = new T.PerspectiveCamera(45, 1.6, 0.1, 200);
  const previous = {},
    events = [];
  let target = previous;
  const renderer = {
    getDrawingBufferSize: (v) => v.set(160, 100),
    getRenderTarget: () => target,
    setRenderTarget: (t) => (target = t),
    render(s) {
      events.push({ s, target, depth: target?.tideCameraOutput });
    },
  };
  const composer = new EffectComposer(renderer);
  const bokeh = new BokehPass(scene, camera, { focus: 4, aperture: 0.001, maxblur: 0.05 });
  composer.addPass(new RenderPass(scene, camera));
  composer.addPass(bokeh);
  composer.addPass(new OutputPass());
  composer.render();
  assert.equal(events.length, 3);
  assert.equal(events[0].depth, 'color-depth');
  assert.equal(events[0].target.tideCameraOutput, undefined);
  assert.equal(bokeh.uniforms.tColor.value, events[0].target.texture);
  assert.equal(target, previous);
  bokeh.uniforms.focus.value = -1;
  assert.throws(() => composer.render(), /focus/);
  bokeh.uniforms.focus.value = 1;
  bokeh.camera = new T.PerspectiveCamera();
  assert.throws(() => composer.render(), /same perspective/);
  bokeh.camera = camera;
  const wrongOrder = new FXAAPass();
  composer.insertPass(wrongOrder, 1);
  assert.throws(() => composer.render(), /immediately/);
  composer.removePass(wrongOrder);
  renderer.render = () => {
    throw Error('interrupted');
  };
  assert.throws(() => composer.render(), /interrupted/);
  assert.equal(events[0].target.tideCameraOutput, undefined);
  assert.equal(target, previous);
  composer.dispose();
  wrongOrder.dispose();
  bokeh.dispose();
});
