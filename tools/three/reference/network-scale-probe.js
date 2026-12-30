// The reference model and both rendered hosts use the same trips, closures,
// and restart. Submit a full final observation after closing the narrow view.
import * as T from '@tide3d/three';
import { simulate } from './network-workload.mjs';

const scene = new T.Scene();
const camera = new T.OrthographicCamera(-528, 528, 330, -330, 1, 1200);
camera.up.set(0, 0, -1);
camera.position.y = 800;
camera.lookAt(0, 0, 0);
const renderer = new T.WebGLRenderer();
renderer.setSize(innerWidth, innerHeight);
if (!renderer.domElement.parentNode) document.body.appendChild(renderer.domElement);
const mesh = new T.InstancedMesh(
  new T.BoxGeometry(4, 3, 8),
  new T.MeshBasicMaterial({ color: 0xffca54 }),
  1000,
);
mesh.frustumCulled = false;
scene.background = new T.Color(0x0a233b);
scene.add(mesh);
const result = simulate(true, (flow) => flow.sync(mesh));
function draw() {
  renderer.render(scene, camera);
}
globalThis.__tideReady = renderer.ready;
globalThis.__tideDraw = draw;
globalThis.__tideFinish = () => {
  const draws = renderer.info.render.calls;
  globalThis.__tideReplayProbe = {
    profile: { firstFrame: { draws }, lastFrame: { draws } },
    result,
    count: mesh.count,
  };
};
if (globalThis.__tideHost.native) renderer.ready.then(() => requestAnimationFrame(draw));
