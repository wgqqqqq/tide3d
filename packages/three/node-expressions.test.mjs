import assert from 'node:assert/strict';
import test from 'node:test';
import * as T from '../../target/tide3d-three/webgpu.js';
import { translateProgram } from '../../target/tide3d-three/target-shaders.js';
import { TargetResources } from '../../target/tide3d-three/target-resources.js';

test('Phong node graphs follow instancing, uniforms, time, light changes and disposal', () => {
  const speed = T.uniform(2);
  const phase = T.positionWorld.add(T.time.mul(speed));
  const material = new T.MeshPhongNodeMaterial({ colorNode: T.sin(phase).add(1).mul(0.5) });
  const mesh = new T.InstancedMesh(new T.BoxGeometry(), material, 8);
  mesh.setColorAt(0, new T.Color(0.75, 1, 0.5));
  const light = new T.DirectionalLight(0xff0000, 2);
  light.updateMatrixWorld();
  const first = material.tideNodeShader([light], 0);
  const p = translateProgram(first, mesh, ['instanceColor'], true);
  assert.match(p.vertex, /vTint=instanceColor/);
  assert.match(p.vertex, /p=instanceMatrix\*p/);
  assert.match(p.fragment, /directLight\(n,v,source0/);
  assert.ok(Object.values(first.uniforms).includes(speed));
  assert.equal(first.uniforms.radiance0.value.r, 2);
  let retired = 0;
  first.addEventListener('dispose', () => retired++);
  speed.value = 3;
  light.intensity = 1;
  assert.equal(material.tideNodeShader([light], 4), first);
  assert.equal(first.uniforms.radiance0.value.r, 1);
  assert.equal(first.uniforms.nodeTime.value, 4);
  const second = material.tideNodeShader([light, new T.PointLight()], 5);
  assert.notEqual(second, first);
  assert.equal(retired, 1);
  second.addEventListener('dispose', () => retired++);
  material.colorNode = T.color(0x0055ff);
  assert.equal(retired, 2);
  const third = material.tideNodeShader([], 6);
  third.addEventListener('dispose', () => retired++);
  material.dispose();
  assert.equal(retired, 3);
});

test('Standard composes color, roughness, height gradients and post-light output', () => {
  const map = new T.Texture();
  const detail = new T.Texture();
  const glow = new T.Texture();
  const relief = T.texture(detail, T.uv()).r.toVar();
  const m = new T.MeshStandardNodeMaterial({
    colorNode: T.mix(T.texture(map), T.vec3(0.2), relief),
    roughnessNode: T.texture(detail).g.remap(0, 1, 0.2, 0.7),
    normalNode: T.bumpMap(relief, 0.5),
    outputNode: T.vec4(T.output.rgb.add(T.texture(glow).rgb), T.output.a),
  });
  const mesh = new T.Mesh(new T.BoxGeometry(), m);
  const shader = m.tideNodeShader([new T.DirectionalLight()], 0.1);
  const p = translateProgram(shader, mesh, [], false);
  assert.equal(p.samplers.length, 3);
  assert.match(p.fragment, /perturb\(vWorld/);
  assert.match(p.fragment, /tideDdy\(vUv\)/);
  assert.match(p.fragment, /localNode0/);
  assert.match(p.fragment, /nodeOutput.rgb/);
  assert.equal(m.clone().outputNode, m.outputNode);
  m.colorNode = T.output.rgb;
  assert.throws(() => m.tideNodeShader([], 0), /only be read in outputNode/);
  const basic = new T.MeshBasicNodeMaterial();
  assert.throws(() => {
    basic.normalNode = T.normalWorldGeometry;
  }, /Unsupported normalNode/);
});

test('range graphs stay on the per-instance path regardless of argument depth', () => {
  const m = new T.MeshStandardNodeMaterial();
  const a = T.range(0, 1),
    b = T.range(0, 1);
  assert.notEqual(a.salt, b.salt);
  m.metalnessNode = T.mix(a, b, T.oscSine(T.time.mul(0.2)));
  assert.equal(m.isInstanceNodeMaterial, true);
  assert.equal(m.isNodeEffect, false);
  m.metalnessNode = T.uniform(0.2);
  assert.equal(m.isInstanceNodeMaterial, false);
  assert.equal(m.isNodeEffect, true);
});

test('shader mip chains are generated from level zero and reused after asynchronous load', () => {
  const images = [],
    retired = [];
  const res = new TargetResources({
    target_release: (id) => retired.push(id),
    target_image: (id, w, h, flags, data) => images.push({ id, w, h, flags, data }),
  });
  const counters = { textureBytes: 0, textureUploads: 0, textureReuses: 0, transferCalls: 0 };
  const map = new T.Texture();
  const placeholder = res.sample(map, counters);
  assert.equal(placeholder, res.sample(new T.Texture(), counters));
  map.image = { width: 4, height: 2, data: new Uint8Array(32) };
  map.needsUpdate = true;
  const id = res.sample(map, counters);
  assert.notEqual(id, placeholder);
  assert.ok(images[1].flags & 4096);
  assert.equal(images[1].data.length, 32);
  const clone = map.clone();
  res.sample(map, counters);
  assert.equal(res.sample(clone, counters), id);
  const shader = new T.ShaderMaterial({
    uniforms: { source: { value: map } },
    vertexShader: 'void main(){gl_Position=vec4(position,1.);}',
    fragmentShader:
      'uniform sampler2D source;void main(){gl_FragColor=textureLod(source,vec2(.5),1.);}',
  });
  const mesh = new T.Mesh(new T.PlaneGeometry(), shader);
  assert.match(translateProgram(shader, mesh, [], false).fragment, /tideLod0/);
  map.generateMipmaps = false;
  assert.throws(() => translateProgram(shader, mesh, [], false), /explicit textureLod/);
  map.dispose();
  assert.deepEqual(retired, []);
  clone.dispose();
  assert.deepEqual(retired, [id]);
  res.dispose();
  assert.deepEqual(retired, [id, placeholder]);
});
