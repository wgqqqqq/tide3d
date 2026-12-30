// One 60 Hz step per accepted frame. Both transports use the same Rust
// decision window, selected population and camera, including on restart.
import * as T from '@tide3d/three';
import { NetworkFlow } from '@tide3d/engine/kits';
import { workload } from './network-workload.mjs';

const { bound, frames, saved } = globalThis.__tideConfig;
const { roads, agents, near, cuts } = workload();
const detour = cuts.slice(1);
if (saved) agents.reverse();
const flow = new NetworkFlow(roads, { agents, view: near }, saved);
if (saved && flow.snapshot() !== saved) throw Error('Reordered restoration changed state');
const start = flow.stats.tick;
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
  agents.length,
);
mesh.frustumCulled = false;
scene.background = new T.Color(0x0a233b);
scene.add(mesh);
if (bound) flow.bind(mesh);

const profile = { draws: [] };
const history = [];
const traffic = [];
let checkpoint;
function draw() {
  const tick = start + history.length + 1;
  const closed = tick <= 60 || tick > 240 ? -1 : tick <= 120 ? detour : cuts;
  const stats = flow.step(closed, near, null);
  if (!bound) flow.sync(mesh);
  renderer.render(scene, camera);
  const { render, tide } = renderer.info;
  if (stats.tick !== tick || render.frame !== history.length + 1)
    throw Error('Simulation and rendering clocks diverged at ' + tick);
  if (stats.visible !== agents.length || mesh.count !== agents.length || stats.violations)
    throw Error('Unexpected visibility or closure violation at ' + tick);
  const { delivered, waiting, stranded, rerouted, occupants, moving } = stats;
  traffic.push({ tick, delivered, waiting, stranded, rerouted, occupants, moving, cruising: flow.cruising });
  const { transferBytes, instanceBytes, boundBatches, boundInstances } = tide;
  const row = {
    triangles: render.triangles,
    submitted: mesh.count,
    boundBatches,
    boundInstances,
    summaryBytes: stats.summaryBytes,
    poseBytes: stats.poseBytes,
    transferBytes,
    instanceBytes,
  };
  history.push(row);
  // The Metal host publishes actual draw counts after the callback.
  if (!globalThis.__tideHost.native) profile.draws.push(render.calls);
  profile.lastFrame = { ...row, instances: tide.instances, path: tide.path };
  profile.firstFrame ??= profile.lastFrame;
  if (tick === 180) checkpoint = flow.snapshot();
}
globalThis.__tideReady = renderer.ready;
globalThis.__tideDraw = draw;
globalThis.__tideFinish = () => {
  globalThis.__tideReplayProbe = {
    profile, history, traffic, checkpoint, start,
    save: flow.snapshot(),
    agentCount: new Set(flow.agents.map((a) => a.key)).size,
  };
  flow.dispose();
  roads.dispose();
};
if (globalThis.__tideHost.native) {
  const frame = () => {
    draw();
    if (history.length < frames) requestAnimationFrame(frame);
  };
  renderer.ready.then(() => requestAnimationFrame(frame));
}
