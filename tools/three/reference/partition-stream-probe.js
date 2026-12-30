// Purely local microtask delays. The same asset, camera and frame sequence run
// on both hosts. Exercise cancellation even when a loader finishes after abort.
import * as T from '@tide3d/three';
import { streamPartition } from '@tide3d/engine';

const renderer = new T.WebGLRenderer();
renderer.setSize(innerWidth, innerHeight);
if (!renderer.domElement.parentNode) document.body.appendChild(renderer.domElement);
const scene = new T.Scene();
const camera = new T.PerspectiveCamera(60, innerWidth / innerHeight, 0.1, 100);
camera.position.z = 5;
const paint = new T.MeshBasicMaterial({ color: 0x528b94 });
const boxBytes = 24 * 32 + 36 * 4;
const planeBytes = 4 * 32 + 6 * 4;
const budgetBytes = boxBytes + 2 * planeBytes;
let starts = 0, aborts = 0, releases = 0, late = 0, peak = 0, running = 0;
const grid = streamPartition({
  cellSize: 1,
  items: Array.from({ length: 17 }, (_, i) => ({ x: i - 8, z: 0 })),
  far: 2,
  concurrency: 2,
  budgetBytes,
  bytes: (cell) => cell.detail === 'near' ? boxBytes : planeBytes,
  async load(cell, request) {
    starts++;
    peak = Math.max(peak, ++running);
    request.onCancel(() => { aborts++; });
    await Promise.resolve();
    const shape = cell.detail === 'near' ? new T.BoxGeometry() : new T.PlaneGeometry();
    shape.addEventListener('dispose', () => { releases++; });
    if (request.cancelled) late++;
    running--;
    return shape;
  },
  mount(cell, shape) {
    const mesh = new T.Mesh(shape, paint);
    mesh.position.x = cell.x;
    scene.add(mesh);
    return { dispose: () => mesh.removeFromParent() };
  },
});
let x = 4;
const samples = [], draws = [];
function draw() {
  const i = samples.length;
  if (i % 2 === 1) grid.budgetBytes = boxBytes;
  camera.position.x = x;
  renderer.render(scene, camera);
  if (!globalThis.__tideHost.native) draws.push(renderer.info.render.calls);
  samples.push({ x, view: grid.stats, residency: renderer.residency() });
  if (i % 2 === 1) {
    // The old view is retired after submission. Both hosts drain load reactions
    // before the next frame. A stale request must not reattach its mesh.
    x = -x;
    grid.update([x, 0]);
    grid.budgetBytes = budgetBytes;
  }
}

globalThis.__tideReady = renderer.ready.then(async () => {
  grid.update([-4, 0]);
  grid.update([x, 0]);
  await grid.settled();
});
globalThis.__tideDraw = draw;
globalThis.__tideFinish = () => {
  grid.dispose();
  paint.dispose();
  globalThis.__tideReplayProbe = {
    profile: { draws, firstFrame: {}, lastFrame: {} },
    samples,
    totals: { starts, aborts, releases, late, peak, running, nodes: scene.children.length },
    closed: grid.stats,
    empty: renderer.residency(),
  };
};
if (globalThis.__tideHost.native) {
  const frame = () => {
    draw();
    if (samples.length < globalThis.__tideConfig.frames) requestAnimationFrame(frame);
  };
  globalThis.__tideReady.then(() => requestAnimationFrame(frame));
}
