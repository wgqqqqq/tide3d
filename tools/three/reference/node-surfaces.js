// This module runs unchanged in r188 WebGPU, Tide Web and QuickJS.
import * as T from 'three/webgpu';
import {
  Break,
  Continue,
  Fn,
  If,
  Loop,
  Switch,
  float,
  fract,
  normalMap,
  output,
  positionWorld,
  texture,
  uniform,
  uv,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';

const renderer = new T.WebGPURenderer({ antialias: true });
renderer.setSize(640, 400, false);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = T.PCFShadowMap;
const scene = new T.Scene();
scene.background = new T.Color(0x182330);
const camera = new T.OrthographicCamera(-3.2, 3.2, 2, -2, 0.1, 20);
camera.position.z = 5;
const sun = new T.DirectionalLight(0xffffff, 2.5);
sun.position.set(-5, 1, 4);
sun.castShadow = true;
sun.shadow.mapSize.set(512, 512);
sun.shadow.bias = -0.0005;
scene.add(sun);

function image(w, h, data) {
  const map = new T.DataTexture(Uint8Array.from(data), w, h);
  map.needsUpdate = true;
  return map;
}
const panorama = image(
  64,
  32,
  Array(64 * 32)
    .fill([32, 84, 160, 255])
    .flat(),
);
panorama.mapping = T.EquirectangularReflectionMapping;
const orm = texture(image(2, 1, [32, 180, 0, 255, 32, 80, 210, 255]));
const normal = texture(image(1, 1, [128, 128, 255, 255]));
const tint = uniform(new T.Color(0x90b8d8));
// World-space ceramic stripes on the receiver. The same ORM texture
// controls two nonlinear factors and a tangent-space map perturbs the normal.
const band = fract(positionWorld.x.mul(1.5).add(uv().y)).smoothstep(0.2, 0.8).toVar();
// One scalar selector controls two distinct uses of vector comparisons.
// The second label of a grouped case and the default both run in this probe.
const pattern = uniform(0);
const ceramic = Fn(() => {
  const gain = vec3(1).toVar();
  Switch(pattern)
    .Case(-1, 1, () => {
      gain.assign(positionWorld.greaterThanEqual(0).select(0.2, 1));
    })
    .Default(() => {
      const inset = uv().greaterThanEqual(0.2).all();
      const arms = uv().lessThanEqual(0.8).any();
      gain.assign(pattern.equal(2).and(inset).and(arms).select(vec3(0.2), vec3(1)));
    });
  return tint.mul(band.mix(0.65, 1)).mul(gain);
});
// A live threshold controls the number of attenuation steps per fragment.
// A threshold of zero leaves the original, fully lit surface untouched.
const threshold = uniform(0);
const attenuation = Fn(() => {
  const first = float(1),
    fade = float(0.6);
  const gain = first.toVar();
  const limit = uv().x.mul(threshold);
  Loop(3, ({ i }) => {
    If(float(i).lessThan(first), () => {
      Continue();
    }).ElseIf(float(i).greaterThan(limit), () => {
      Break();
    });
    gain.mulAssign(fade);
  });
  return vec4(output.rgb.mul(gain), output.a);
});
const floor = new T.Mesh(
  new T.PlaneGeometry(6, 3.5),
  new T.MeshStandardNodeMaterial({
    colorNode: ceramic(),
    normalNode: normalMap(normal, vec2(0.5)),
    roughnessNode: orm.g.sqrt(),
    metalnessNode: orm.b.mul(band).saturate(),
    outputNode: attenuation(),
  }),
);
const mask = image(
  4,
  1,
  [255, 180, 128, 255, 255, 180, 128, 0, 255, 180, 128, 255, 255, 180, 128, 255],
);
const panel = new T.Mesh(
  new T.PlaneGeometry(1.2, 1.4),
  new T.MeshPhongNodeMaterial({
    side: T.DoubleSide,
    // r188's shadow override reads colorNode.a. Combine the image
    // cutout with a second, horizontal opening computed per fragment.
    colorNode: texture(mask).mul(vec4(1, 0.22, 0.03, uv().y.sub(0.5).abs().step(0.075))),
    alphaTest: 0.5,
  }),
);
panel.position.set(-1.85, 0.25, 1.2);
scene.add(panel, floor);

function draw(mode) {
  panel.castShadow = mode !== 'cast';
  floor.receiveShadow = mode !== 'receive';
  scene.environment = mode === 'environment' ? null : panorama;
  tint.value.setHex(mode === 'uniform' ? 0x308046 : 0x90b8d8);
  threshold.value = mode === 'control' ? 3 : 0;
  pattern.value = mode === 'lanes' ? 1 : mode === 'reduce' ? 2 : 0;
  renderer.render(scene, camera);
}
globalThis.surfaceCase = { renderer, draw };
