// One mesh with its red front submitted before the blue rear. In a split
// draw the rear must contribute even when the front writes depth.
import * as T from 'three/webgpu';
const renderer = new T.WebGPURenderer({ antialias: true });
renderer.setSize(640, 400, false);
const scene = new T.Scene();
scene.background = new T.Color(0x000000);
const camera = new T.OrthographicCamera(-3.2, 3.2, 2, -2, 0.1, 20);
camera.position.z = 5;

const geometry = new T.BufferGeometry();
const positions = [];
const colors = [];
for (const z of [1, 0]) {
  for (const [x, y] of [
    [-1, -1],
    [1, -1],
    [-1, 1],
    [1, 1],
  ]) {
    positions.push(x, y, z);
    colors.push(z, 0, 1 - z);
  }
}
geometry.setAttribute('position', new T.Float32BufferAttribute(positions, 3));
geometry.setAttribute('color', new T.Float32BufferAttribute(colors, 3));
geometry.setIndex([0, 1, 2, 2, 1, 3, 4, 6, 5, 6, 7, 5]);
geometry.computeVertexNormals();
const material = new T.MeshBasicMaterial({
  side: T.DoubleSide,
  vertexColors: true,
  transparent: true,
  opacity: 128 / 255,
});
const left = new T.Mesh(geometry, material);
const right = new T.Mesh(geometry, material);
left.position.x = -1.3;
right.position.x = 1.3;
right.scale.x = -1;

// A nearer layer must sort after both objects regardless of insertion order.
const stripe = new T.Mesh(
  new T.PlaneGeometry(5.4, 0.5),
  new T.MeshBasicMaterial({
    transparent: true,
    color: 0x00ff00,
    opacity: 128 / 255,
    depthWrite: false,
  }),
);
stripe.position.z = 2;
scene.add(stripe, left, right);

// A transmissive pane between the shells and stripe. Against black, the
// emissive term isolates the order of source-over blending from the BRDF.
// Keep depth testing enabled so a tilted pane is also cut by the shells.
const pane = new T.Mesh(
  new T.PlaneGeometry(5, 1.5),
  new T.MeshPhysicalMaterial({
    color: 0x000000,
    emissive: 0x00ffff,
    transmission: 1,
    roughness: 0,
    transparent: true,
    depthWrite: false,
    opacity: 128 / 255,
  }),
);
const layer = new T.Group();
layer.add(pane);
scene.add(layer);

function draw(mode) {
  layer.visible = mode.startsWith('pane');
  pane.position.z = mode === 'paneNear' ? 2.5 : 1.45;
  pane.rotation.y = mode === 'paneTilt' ? Math.asin(0.6) : 0;
  pane.renderOrder = mode === 'paneFirst' || mode === 'paneGroup' ? -1 : 0;
  layer.renderOrder = mode === 'paneGroup' ? 1 : 0;
  material.depthWrite = mode !== 'singleNoWrite';
  material.forceSinglePass = mode === 'single' || mode === 'singleNoWrite';
  stripe.renderOrder = mode === 'order' ? -1 : 0;
  renderer.render(scene, camera);
}
globalThis.surfaceCase = { renderer, draw };
