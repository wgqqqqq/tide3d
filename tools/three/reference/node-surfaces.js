// This module runs unchanged in r188 WebGPU, Tide Web and QuickJS.
import * as T from 'three/webgpu';
import { color, normalMap, texture, uniform, vec2 } from 'three/tsl';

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
const floor = new T.Mesh(
  new T.PlaneGeometry(6, 3.5),
  new T.MeshStandardNodeMaterial({
    colorNode: tint,
    normalNode: normalMap(normal, vec2(0.5)),
    roughnessNode: orm.g,
    metalnessNode: orm.b,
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
    colorNode: texture(mask).mul(color(0xff8030)),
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
  renderer.render(scene, camera);
}
globalThis.nodeCase = { renderer, draw };
