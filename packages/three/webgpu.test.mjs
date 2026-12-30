import assert from 'node:assert/strict';
import test from 'node:test';
import * as T from '../../target/tide3d-three/webgpu.js';

test('RTT color expressions reuse the shader on uniform edits and retire it on graph changes', () => {
  const source = new T.RenderTarget(32, 32);
  const base = T.texture(source.texture);
  const material = new T.MeshBasicNodeMaterial();
  material.colorNode = base;
  assert.equal(material.map, source.texture);
  const xy = T.uniform(new T.Vector2(0.3, 0.65));
  const quad = new T.QuadMesh(material);
  let compiled;
  const renderer = {
    render(scene, camera) {
      assert.ok(camera.isOrthographicCamera);
      compiled = scene.children[0].material;
    },
  };
  material.colorNode = T.hue(T.saturation(base.rgb, xy.x), xy.y.oneMinus()).toInspector('screen');
  assert.equal(material.isNodeEffect, true);
  quad.render(renderer);
  const first = compiled;
  let retired = 0;
  first.addEventListener('dispose', () => retired++);
  assert.match(first.fragmentShader, /hueAdjust\(saturationAdjust/);
  xy.value.set(0.2, 0.75);
  quad.render(renderer);
  assert.equal(compiled, first);
  assert.ok(Object.values(compiled.uniforms).includes(xy));
  assert.equal(retired, 0);
  material.colorNode = T.saturation(base, 0.5);
  quad.render(renderer);
  assert.notEqual(compiled, first);
  assert.equal(retired, 1);
  compiled.addEventListener('dispose', () => retired++);
  quad.dispose();
  assert.equal(retired, 2);
  source.dispose();
  material.dispose();
});
test('incompatible texture nodes fail explicitly', () => {
  const material = new T.MeshBasicNodeMaterial();
  assert.throws(() => {
    material.colorNode = { op: 'texture' };
  }, /colorNode/);
  assert.throws(() => T.uniform(Infinity), /uniform/);
  assert.throws(() => T.texture({}), /texture/);
});
