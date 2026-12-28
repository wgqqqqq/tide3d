// Run from the repository root with Node 22.15+.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { resolve } from 'node:path';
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
const { bakeShader } = await import('../../packages/three/shaders.js');
const vertexShader = `
  varying vec2 tex;
  varying vec3 direction;
  void main() {
    tex = uv;
    direction = normal;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    gl_Position.z = gl_Position.w;
  }`;
const fragmentShader = `
  varying vec2 tex;
  varying vec3 direction;
  uniform sampler2D map;
  uniform vec3 tint;
  uniform float intensity;
  float ramp(vec3 n) {
    float f = dot(normalize(n),vec3(0., 0., 1.));
    return smoothstep(0.,1., f);
  }
  void main() {
    vec3 c = texture2D(map,tex).rgb;
    c *= ramp(direction);
    float fade = clamp(length(cameraPosition)*.1,0.,1.);
    gl_FragColor = vec4(mix(tint, c, fade) * intensity, 1.);
    #include <colorspace_fragment>
  }`;
const data = new Uint8Array([128, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255]);
const map = new T.DataTexture(data, 2, 2);
map.colorSpace = T.SRGBColorSpace;
let reads = 0;
const pixels = (t) => {
  reads++;
  const { width, height, data } = t.image;
  return [width, height, data];
};
const shader = new T.ShaderMaterial({
  side: T.BackSide,
  depthWrite: false,
  vertexShader,
  fragmentShader,
  uniforms: { map: { value: map }, tint: { value: new T.Color(0, 1, 0) }, intensity: { value: 1 } },
});
const geo = new T.PlaneGeometry();
const camera = new T.PerspectiveCamera();
camera.position.z = 10;
camera.updateMatrixWorld();
const mesh = new T.Mesh(geo, shader);
const apply = (obj = mesh) => bakeShader(obj, shader, camera, pixels);
const a = apply();
assert.equal(a.reason, undefined);
assert.ok(a.farDepth && a.updated);
assert.equal(a.geometry.index, geo.index);
assert.equal(a.geometry.attributes.position, geo.attributes.position);
assert.notEqual(a.material, shader);
assert.ok(a.material.isMeshBasicMaterial && a.material.vertexColors);
assert.equal(a.material.depthWrite, false);
assert.equal(a.material.side, T.BackSide);
assert.equal(geo.attributes.color, undefined);
const colors = a.geometry.attributes.color;
assert.deepEqual([...colors.array.slice(0, 3)], [0, 0, 1]);
assert.ok(Math.abs(colors.getX(2) - 0.21586) < 1e-5);
assert.equal(apply().updated, false);
assert.equal(reads, 1);

// Distinct draw ranges and index buffers sharing the same inputs must share
// one result, but replacing a single input attribute must break the alias.
const other = new T.BufferGeometry();
for (const [key, v] of Object.entries(geo.attributes)) other.setAttribute(key, v);
other.setIndex([1, 0, 3]);
const part = new T.Mesh(other, shader);
const shared = apply(part);
assert.equal(shared.updated, false);
assert.equal(shared.geometry.attributes.color, colors);
assert.notEqual(shared.geometry, a.geometry);
assert.equal(shared.geometry.index, other.index);
other.setAttribute('uv', geo.attributes.uv.clone());
const independent = apply(part);
assert.equal(independent.updated, true);
assert.notEqual(independent.geometry.attributes.color, colors);
geo.attributes.uv.setXY(0, 1.75, 0.25);
geo.attributes.uv.needsUpdate = true;
map.wrapS = T.RepeatWrapping;
assert.equal(apply().updated, true);
assert.deepEqual([...colors.array.slice(0, 3)], [0, 1, 0]);
map.flipY = true;
assert.equal(apply().updated, true);
assert.deepEqual([...colors.array.slice(0, 3)], [1, 1, 1]);
assert.equal(reads, 1);
map.needsUpdate = true;
assert.ok(apply().updated);
assert.equal(reads, 2);

// Uniform refreshes use real time on native replay, independent of JS frames.
globalThis.__tideHost = { native: true };
const clock = Date.now;
let time = 1_000_000;
Date.now = () => time;
try {
  shader.needsUpdate = true;
  assert.ok(apply().updated);
  shader.uniforms.intensity.value = 0.25;
  assert.equal(apply().updated, false);
  time += 500;
  assert.ok(apply().updated);
  assert.equal(colors.getY(0), 0.25);
  camera.position.z = 0;
  camera.updateMatrixWorld();
  time += 500;
  assert.ok(apply().updated);
  assert.deepEqual([...colors.array.slice(0, 3)], [0, 0.25, 0]);
} finally {
  Date.now = clock;
  delete globalThis.__tideHost;
}

shader.fragmentShader = `
  float gain(vec2 seed){
    vec3 q=fract(seed.xyx);
    q+=dot(q,q.yzx);
    return q.x;
  }
  void main(void) {
    vec2 p=vec2(.25,.5);
    float ratio=atan(0.,1.)+asin(0.)-1e-2;
    gl_FragColor=vec4(gain(p),1.+ratio*2.,pow(abs(-.5),2.),1.);
  }`;
const changed = apply();
assert.ok(changed.updated);
const [r, g, b] = changed.geometry.attributes.color.array;
assert.equal(r, 0.5625);
assert.ok(Math.abs(g - 0.98) < 1e-6);
assert.equal(b, 0.25);

// Only evaluate referenced vertices once, even when indices overlap. Sectors
// added during the refresh interval must see the existing uniform snapshot.
const sparseGeometry = new T.PlaneGeometry(1, 1, 4, 4);
const attr = sparseGeometry.attributes.normal;
let readsNormal = 0;
const get = attr.getComponent.bind(attr);
attr.getComponent = (i, c) => {
  readsNormal++;
  return get(i, c);
};
sparseGeometry.setIndex([0, 1, 2]);
const sparseMat = new T.ShaderMaterial({
  vertexShader,
  fragmentShader:
    'varying vec3 direction; uniform float gain; void main(){ gl_FragColor=vec4(gain*direction,1.); }',
  uniforms: { gain: { value: 1 } },
});
const sector = new T.Mesh(sparseGeometry, sparseMat);
const first = bakeShader(sector, sparseMat, camera, pixels);
assert.equal(first.updated, true);
assert.equal(readsNormal, 9);
sparseGeometry.setIndex([2, 3, 4]);
sparseMat.uniforms.gain.value = 0.1;
const next = bakeShader(sector, sparseMat, camera, pixels);
assert.equal(next.geometry.attributes.color.getZ(4), 1);
assert.equal(readsNormal, 15);
assert.equal(bakeShader(sector, sparseMat, camera, pixels).updated, false);
assert.equal(readsNormal, 15);
sparseMat.needsUpdate = true;
assert.ok(bakeShader(sector, sparseMat, camera, pixels).updated);
assert.equal(readsNormal, 24);

// Fail closed for programs outside the subset. Never execute arbitrary input.
shader.fragmentShader = 'void main(){gl_FragColor=vec4(1.,1.,1.,.5);}';
assert.match(apply().reason, /alpha/);
shader.fragmentShader = 'void main(){discard;}';
assert.match(apply().reason, /unsupported statement/);
shader.fragmentShader =
  'float rec(float n){return rec(n);}void main(){gl_FragColor=vec4(rec(1.));}';
assert.match(apply().reason, /recursive/);
shader.fragmentShader = 'void main(){globalThis.UNSAFE=1.;}';
assert.match(apply().reason, /unsupported/);
assert.equal(globalThis.UNSAFE, undefined);
shader.fragmentShader = fragmentShader;
shader.vertexShader = vertexShader.replace('vec4(position,', 'vec4(position*2.,');
assert.match(apply().reason, /unsupported vertex/);
console.log('GLSL subset, attribute sharing, texture sampling and invalidation passed');
