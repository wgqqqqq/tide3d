import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import * as T from '../../target/tide3d-three/index.js';
const hook = registerHooks({
  resolve(name, ctx, next) {
    if (name === '@tide3d/three')
      return {
        url: new URL('../../target/tide3d-three/index.js', import.meta.url).href,
        shortCircuit: true,
      };
    return next(name, ctx);
  },
});
const {
  FrameHistory,
  EffectComposer,
  RenderPass,
  OutputPass,
  ShaderPass,
  FilmPass,
  MotionBlurPass,
  TemporalAAPass,
  AutoExposurePass,
  DynamicResolution,
  ReflectionProbe,
  LocalProbePass,
  VolumetricFog,
  DirectionalDepth,
  HDRPyramid,
} = await import('./composer.js');
hook.deregister();

function rig(...passes) {
  const camera = new T.PerspectiveCamera(),
    scene = new T.Scene(),
    target = new T.WebGLRenderTarget();
  const draws = [];
  const renderer = {
    live: target,
    shadowMap: { enabled: true },
    getDrawingBufferSize(v) {
      return v.set(100, 80);
    },
    getRenderTarget() {
      return this.live;
    },
    setRenderTarget(t) {
      this.live = t;
    },
    render(s, c) {
      const uniforms = s.children[0]?.material?.uniforms;
      draws.push({
        s,
        c,
        projection: c.projectionMatrix.clone(),
        layout: this.live?.tideCameraOutput,
        w: this.live?.width,
        blend: uniforms?.blendWeight?.value,
        velocity: uniforms?.tVelocity?.value,
        exposure: uniforms?.settings?.value?.w,
      });
      if (this.fail === draws.length) throw Error('Injected failure');
    },
  };
  const chain = new EffectComposer(renderer);
  for (const p of [new RenderPass(scene, camera), ...passes, new OutputPass()]) chain.addPass(p);
  return { camera, scene, chain, renderer, target, draws };
}
test('adaptive resolution respects a cooldown, bounds, and explicit sizes', () => {
  const d = new DynamicResolution({ window: 1, budgetMs: 10, minScale: 0.7 });
  for (const v of [NaN, 0, -1, 9999, 10]) assert.equal(d.sample(v), 1);
  assert.equal(d.sample(40), 0.85);
  assert.equal(d.sample(40), 0.7);
  assert.equal(d.sample(2), 0.7);
  assert.equal(d.sample(2), 0.7);
  assert.equal(d.sample(2), 0.75);
  const { chain, draws } = rig();
  chain.dynamicResolution = d;
  chain.render();
  assert.equal(draws[0].w, 75);
  chain.setSize(55, 41);
  chain.render(0.04);
  assert.equal(chain.readBuffer.width, 55);
  assert.throws(() => chain.render(-1), /delta/);
  assert.throws(() => new DynamicResolution({ window: 0 }), /window/);
  chain.dispose();
});
test('camera jitter and injected velocity are scoped to one successful frame', () => {
  const aa = new TemporalAAPass({ historyWeight: 0.76 });
  const shader = new ShaderPass({
    uniforms: { tDiffuse: { value: null }, tVelocity: { value: null } },
    fragmentShader: 'void main(){}',
  });
  const { chain, camera, draws, target, renderer } = rig(aa, new MotionBlurPass(), shader);
  const before = camera.projectionMatrix.clone(),
    inverse = camera.projectionMatrixInverse.clone();
  const blend = () => draws.filter((d) => d.blend !== undefined).at(-1).blend;
  chain.render();
  assert.ok(!before.equals(draws[0].projection));
  assert.ok(
    before.equals(camera.projectionMatrix) && inverse.equals(camera.projectionMatrixInverse),
  );
  assert.equal(blend(), 0);
  assert.ok(draws.some((d) => d.velocity?.isRenderTargetTexture));
  assert.equal(shader.uniforms.tVelocity.value, null);
  chain.render();
  assert.equal(blend(), 0.76);
  chain.resetHistory();
  chain.render();
  assert.equal(blend(), 0);
  renderer.fail = draws.length + 7;
  assert.throws(() => chain.render(), /Injected/);
  assert.equal(renderer.live, target);
  assert.equal(shader.uniforms.tVelocity.value, null);
  assert.ok(
    before.equals(camera.projectionMatrix) && inverse.equals(camera.projectionMatrixInverse),
  );
  chain.render();
  assert.equal(blend(), 0);
  chain.setSize(70, 51);
  chain.render();
  assert.equal(blend(), 0);
  chain.dispose();
});
test('metering follows simulation delta and rejects invalid film chains', () => {
  const meter = new AutoExposurePass({ seconds: 2 });
  const { chain, draws } = rig(meter);
  chain.render(1);
  chain.render(1);
  assert.deepEqual(
    draws.map((d) => d.exposure).filter((v) => v !== undefined),
    [1, 1 - Math.exp(-0.5)],
  );
  const film = new FilmPass();
  chain.insertPass(film, 1);
  assert.throws(() => chain.render(), /directly precede/);
  chain.removePass(meter);
  film.lut = new T.DataTexture(new Uint8Array(16), 2, 2);
  assert.throws(() => chain.render(), /LUT/);
  film.lut = null;
  for (const key of ['acesMix', 'streak', 'sharpen']) {
    film[key] = -1;
    assert.throws(() => chain.render(), RangeError);
    film[key] = 0;
  }
  chain.render();
  chain.dispose();
});
test('light depth, HDR levels and probe faces restore target and recover after an exception', () => {
  const { renderer, target, scene, camera } = rig();
  const sun = new T.DirectionalLight();
  const depth = new DirectionalDepth(sun, 128);
  renderer.fail = 1;
  assert.throws(() => depth.capture(renderer, scene), /Injected/);
  assert.equal(renderer.shadowMap.enabled, true);
  assert.equal(renderer.live, target);
  const probe = new ReflectionProbe();
  renderer.fail = 3;
  assert.throws(() => probe.capture(renderer, scene), /Injected/);
  assert.equal(probe.needsUpdate, true);
  assert.equal(renderer.live, target);
  probe.capture(renderer, scene);
  assert.equal(probe.needsUpdate, false);
  const pyramid = new HDRPyramid(5);
  const levels = pyramid.render(renderer, new T.WebGLRenderTarget(7, 3), camera);
  assert.deepEqual(
    levels.map((t) => [t.image.width, t.image.height]),
    [
      [4, 2],
      [2, 1],
      [1, 1],
    ],
  );
  assert.equal(renderer.live, target);
  assert.throws(() => new LocalProbePass([]), /ReflectionProbes/);
  assert.throws(() => new VolumetricFog(new T.PointLight()), /DirectionalLight/);
  assert.throws(() => new DirectionalDepth(sun, 0), /shadow size/);
  for (const resource of [probe, depth, pyramid]) resource.dispose();
});

test('history swaps only after successful writes, including target restoration', () => {
  const { renderer, target } = rig();
  const history = new FrameHistory();
  const draw = (previous, next) => {
    assert.equal(renderer.live, next);
    assert.notEqual(previous, next.texture);
  };
  const first = history.render(renderer, 10, 12, draw);
  history.render(renderer, 10, 12, (prev, next) => {
    assert.equal(prev, first);
    draw(prev, next);
  });
  assert.notEqual(history.texture, first);
  assert.throws(
    () =>
      history.render(renderer, 10, 12, () => {
        throw Error('failed');
      }),
    /failed/,
  );
  assert.equal(history.texture, null);
  assert.equal(renderer.live, target);
  history.render(renderer, 10, 12, draw);
  history.render(renderer, 11, 12, (prev) => assert.equal(prev, null));
  history.dispose();
  assert.equal(history.texture, null);
});

test('leading fog may borrow opaque depth until a second depth reader is registered', () => {
  const fog = new VolumetricFog(new T.DirectionalLight(), { shadows: false, packDepth: true });
  const { chain, draws, scene, renderer, target } = rig(fog);
  const frames = () => {
    draws.length = 0;
    chain.render();
    return draws.filter((d) => d.s === scene).map((d) => d.layout);
  };
  assert.deepEqual(frames(), ['color-depth']);
  const resolve = draws[2].s.children[0].material.uniforms;
  assert.equal(resolve.imageMap.value, resolve.fullDepth.value);
  assert.equal(resolve.packedDepth.value, 1);
  assert.equal(resolve.imageMap.value.renderTarget.tideCameraOutput, undefined);
  fog.packDepth = false;
  assert.deepEqual(frames(), ['reflectance-depth', undefined]);
  assert.notEqual(resolve.imageMap.value, resolve.fullDepth.value);
  assert.equal(resolve.packedDepth.value, 0);
  fog.packDepth = true;
  const extra = new VolumetricFog(new T.DirectionalLight(), { shadows: false });
  extra.enabled = false;
  chain.insertPass(extra, 2);
  assert.deepEqual(frames(), ['reflectance-depth', undefined]);
  extra.enabled = true;
  assert.deepEqual(frames(), ['reflectance-depth', undefined]);
  chain.removePass(extra);
  renderer.fail = 2;
  assert.throws(frames, /Injected/);
  assert.equal(renderer.live, target);
  renderer.fail = null;
  assert.deepEqual(frames(), ['color-depth']);
  for (const resource of [extra, fog, chain]) resource.dispose();
});
