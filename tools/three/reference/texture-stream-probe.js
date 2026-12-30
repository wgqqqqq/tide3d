// The clock and the anchor keep advancing while two codecs run. A view change
// must drop active and queued work without publishing a single stale texture.
import * as T from '@tide3d/three';
import { loadTexture, textureDecodeStats, streamPartition } from '@tide3d/engine';

const { frames, cycles, side } = globalThis.__tideConfig;
const bytes = globalThis.textureFixture;
const charge = side * side * 4;
const renderer = new T.WebGLRenderer();
renderer.setSize(innerWidth, innerHeight);
if (!renderer.domElement.parentNode) document.body.appendChild(renderer.domElement);
const scene = new T.Scene();
const camera = new T.PerspectiveCamera(60, innerWidth / innerHeight, 0.1, 100);
camera.position.z = 5;
const anchor = new T.Mesh(new T.PlaneGeometry(), new T.MeshBasicMaterial({ color: 0x42a68b }));
anchor.position.y = -1.5;
scene.add(anchor);
const now = globalThis.__native?.clock ?? (() => performance.now());
const visits = [], draws = [];
let tick = 0, backgroundTicks = 0, releases = 0, uploaded = 0, retries = 0;
let submitMs, started, abandoned, error, restart = false;
const stream = streamPartition({
  cellSize: 1, far: 1, concurrency: 3, bytes: charge, budgetBytes: 3 * charge,
  items: [-5, -4, -3, 3, 4, 5].map((x) => ({ x, z: 0 })),
  load(cell, request) {
    const source = cell.x === 4 && !retries ? bytes.subarray(0, 12) : bytes;
    return loadTexture(source, request);
  },
  mount(cell, texture) {
    const { width, height, data } = texture.image;
    if (cell.x < 0 || !texture.isDataTexture || texture.colorSpace !== T.SRGBColorSpace ||
        !texture.flipY || width !== side || height !== side || data.length !== charge ||
        data.slice(0, 4).join() !== '41,121,199,255' || data.slice(-4).join() !== '213,87,60,255')
      throw Error('Invalid streaming texture');
    texture.addEventListener('dispose', () => releases++);
    const mesh = new T.Mesh(new T.PlaneGeometry(), new T.MeshBasicMaterial({ map: texture }));
    mesh.position.x = (cell.x - 4) * 1.25;
    scene.add(mesh);
    return { dispose() {
      mesh.removeFromParent();
      mesh.geometry.dispose();
      mesh.material.dispose();
    } };
  },
});

function draw() {
  tick++;
  // Native holds pending draws until their command encoder has consumed them.
  // Check both hosts after submission and before the next render can evict anything.
  const last = visits.at(-1);
  if (last && !last.retired) last.retired = renderer.residency();
  if (tick === 1) {
    const start = now();
    stream.update([-4, 0]);
    submitMs = now() - start;
    started = textureDecodeStats();
    stream.update([4, 0]);
    abandoned = stream.stats;
  } else if (restart) {
    stream.update([4, 0]);
    restart = false;
  }
  if (stream.stats.failures.length && !retries) {
    error = stream.stats.failures[0];
    retries++;
    if (!stream.retry('4,0')) throw Error('Failed texture could not be retried');
  }
  if (textureDecodeStats().running) backgroundTicks++;
  anchor.rotation.z = tick / 60;
  renderer.render(scene, camera);
  if (renderer.info.render.frame !== tick) throw Error('Lost a render callback');
  if (!globalThis.__tideHost.native) draws.push(renderer.info.render.calls);
  uploaded += renderer.info.tide.textureBytes;
  if (stream.stats.residentBytes === 3 * charge) {
    const resident = renderer.residency();
    stream.update([0, 0]);
    visits.push({ tick, resident });
    restart = visits.length < cycles;
  }
}

globalThis.__tideDraw = draw;
globalThis.__tideReady = renderer.ready;
globalThis.__tideFinish = () => {
  stream.dispose();
  anchor.removeFromParent();
  anchor.geometry.dispose();
  anchor.material.dispose();
  globalThis.__tideReplayProbe = {
    profile: { draws, firstFrame: {}, lastFrame: {} },
    started, submitMs, abandoned, error, retries, tick, backgroundTicks, releases, uploaded, visits,
    decoder: textureDecodeStats(), stream: stream.stats, empty: renderer.residency(),
  };
};
if (globalThis.__tideHost.native) {
  const frame = () => {
    draw();
    if (tick < frames) requestAnimationFrame(frame);
  };
  renderer.ready.then(() => requestAnimationFrame(frame));
}
