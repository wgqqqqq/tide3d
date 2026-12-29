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
const { EffectComposer, RenderPass, UnrealBloomPass, OutputPass } = await import('./composer.js');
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
      assert.equal(c, camera);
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
    [79, 40, 40, 40, 20, 20, 10, 10, 5, 5, 3, 3],
  );
  assert(draws.slice(0, -1).every((d) => d.target.texture.type === T.HalfFloatType));
  assert.equal(draws.at(-1).target, null);
  const uniforms = draws.at(-1).s.children[0].material.uniforms;
  for (let i = 0; i < 5; i++) {
    assert.equal(uniforms['mip' + i].value, draws[3 + 2 * i].target.texture);
    assert(Math.abs(uniforms['gain' + i].value - 1.8) < 1e-6);
  }
  w = h = 32;
  glow.enabled = false;
  chain.setSize(w, h);
  chain.render();
  assert.equal(draws[0].target, draws[13].target);
  assert.equal(draws[11].target.height, 1);
  assert.equal(uniforms.gain2.value, 0);
  const error = Error('invalid shader');
  renderer.render = () => {
    throw error;
  };
  assert.throws(() => chain.render(), error);
  assert.equal(target, null);
  chain.dispose();
  chain.dispose();
});
