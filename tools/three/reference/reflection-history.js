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
const foreground = lamp.clone();
foreground.position.z = 1;
foreground.scale.setScalar(1.5);
const replacement = lamp.clone();
const root = new T.Group();
root.add(lamp);
scene.add(floor, root, foreground, replacement);
const reflection = T.ssr(T.pass(scene, camera));
reflection.maxDistance.value = 6;
reflection.binaryRefine = true;
const pipeline = new T.RenderPipeline(renderer, reflection);

function draw(mode, prior) {
  reflection.temporal = mode !== 'control';
  const shifted = prior && (mode === 'pan' || mode === 'combined');
  camera.position.set(shifted ? 3 : 0, 2.5, 5);
  camera.lookAt(shifted ? 3 : 0, 1, 0);
  foreground.visible = prior && mode === 'occlusion';
  replacement.visible = prior && mode === 'replace';
  lamp.visible = !replacement.visible;
  root.rotation.y = prior && mode === 'rotate' ? 0.45 : 0;
  root.position.x = prior && (mode === 'object' || mode === 'combined') ? 2.25 : 0;
  lamp.position.z = prior && mode === 'dolly' ? 1 : 0;
  lamp.material.emissive.setHex(prior ? (mode === 'cut' ? 0xff4411 : 0x72a8d9) : 0x6699cc);
  if (!prior && mode === 'reset') pipeline.resetHistory();
  pipeline.render();
  return pipeline.info.reflection;
}

globalThis.historyFixture = { renderer, draw, pipeline };
