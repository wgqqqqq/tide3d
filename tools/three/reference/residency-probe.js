// Runs in either offscreen host. One mesh stays resident while each arriving
// group owns two geometries and shares the first mesh's material and maps.
import * as T from '@tide3d/three';

const renderer = new T.WebGLRenderer();
renderer.setSize(innerWidth, innerHeight);
if (!renderer.domElement.parentNode) document.body.appendChild(renderer.domElement);
const scene = new T.Scene();
const camera = new T.PerspectiveCamera(60, innerWidth / innerHeight, 0.1, 100);
camera.position.z = 5;
const image = (r, g, b) => {
  const map = new T.DataTexture(new Uint8Array([r, g, b, 255]), 1, 1);
  map.needsUpdate = true;
  return map;
};
const surface = (color) =>
  new T.MeshStandardMaterial({ map: image(...color), roughnessMap: image(128, 128, 128) });

const anchor = new T.Mesh(new T.PlaneGeometry(), surface([80, 200, 160]));
scene.add(anchor, new T.AmbientLight(0xffffff, 2));

function load() {
  const shape = new T.BoxGeometry();
  const left = new T.Mesh(shape, anchor.material);
  const right = new T.Mesh(shape, anchor.material);
  left.position.x = -1.5;
  right.position.x = 1.5;
  const detail = new T.Mesh(new T.PlaneGeometry(), surface([220, 130, 60]));
  detail.position.y = 1.5;
  const group = new T.Group().add(left, right, detail);
  scene.add(group);
  return () => {
    scene.remove(group);
    shape.dispose();
    disposeOwned(detail);
  };
}

function disposeOwned(mesh) {
  mesh.geometry.dispose();
  mesh.material.dispose();
  mesh.material.map.dispose();
  mesh.material.roughnessMap.dispose();
}

let release;
const samples = [],
  draws = [];
function draw() {
  const i = samples.length;
  if (i % 2) release = load();
  else if (i) {
    release();
    release = null;
  }
  const before = renderer.residency();
  renderer.render(scene, camera);
  const { tide, render } = renderer.info;
  if (render.frame !== i + 1) throw Error('Missing renderer frame');
  if (!globalThis.__tideHost.native) draws.push(render.calls);
  samples.push({
    before,
    after: renderer.residency(),
    uploads: tide.geometryUploads,
    textureBytes: tide.textureBytes,
  });
}

globalThis.__tideFinish = () => {
  // Both hosts have completed the final draw. Releasing the last owner must
  // bring all resident resources to zero without another render or teardown.
  scene.remove(anchor);
  disposeOwned(anchor);
  globalThis.__tideReplayProbe = {
    profile: { draws, firstFrame: {}, lastFrame: {} },
    samples,
    empty: renderer.residency(),
  };
};
globalThis.__tideDraw = draw;
globalThis.__tideReady = renderer.ready;
if (globalThis.__tideHost.native) {
  const frame = () => {
    draw();
    if (samples.length < globalThis.__tideConfig.frames) requestAnimationFrame(frame);
  };
  renderer.ready.then(() => requestAnimationFrame(frame));
}
