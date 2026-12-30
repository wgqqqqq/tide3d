// Change the prior frame only. All modes end with the exact same camera,
// scene and colors, which makes any stale history directly measurable.
import * as T from 'three/webgpu';

const renderer = new T.WebGPURenderer();
renderer.setSize(640, 400, false);
const scene = new T.Scene();
scene.background = new T.Color(0x071923);
const camera = new T.PerspectiveCamera(55, 1.6, 0.1, 50);
const floor = new T.Mesh(
  new T.PlaneGeometry(36, 36),
  new T.MeshStandardMaterial({ color: 0xffffff, metalness: 1, roughness: 0.05 }),
);
floor.rotation.x = -Math.PI / 2;
const lamp = new T.Mesh(
  new T.PlaneGeometry(2, 2),
  new T.MeshStandardMaterial({ color: 0, emissive: 0x6699cc }),
);
lamp.position.set(0, 1.1, 0);
scene.add(floor, lamp);
const reflection = T.ssr(T.pass(scene, camera));
reflection.maxDistance.value = 6;
reflection.binaryRefine = true;
const pipeline = new T.RenderPipeline(renderer, reflection);

function draw(mode, prior) {
  reflection.temporal = mode !== 'control';
  const shifted = prior && mode === 'pan';
  camera.position.set(shifted ? 3 : 0, 2.5, 5);
  camera.lookAt(shifted ? 3 : 0, 1, 0);
  lamp.position.z = prior && mode === 'occlusion' ? 1 : 0;
  lamp.material.emissive.setHex(prior ? (mode === 'cut' ? 0xff4411 : 0x72a8d9) : 0x6699cc);
  if (!prior && mode === 'reset') pipeline.resetHistory();
  pipeline.render();
  return pipeline.info.reflection;
}

globalThis.historyFixture = { renderer, draw, pipeline };
