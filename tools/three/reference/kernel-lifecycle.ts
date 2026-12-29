// Diagnostic only. WebGPU and QuickJS execute this exact same bundle.
import * as T from '@tide3d/three';
import { GpuKernel } from '@tide3d/engine/compute';

const renderer = new T.WebGLRenderer();
renderer.setSize(640, 400, false);
document.body.appendChild(renderer.domElement);
const scene = new T.Scene(),
  other = new T.Scene();
const camera = new T.PerspectiveCamera(55, 1.6, 0.1, 50);
camera.position.z = 7;
const second = camera.clone();
const target = new T.WebGLRenderTarget(96, 60);
const geometry = new T.BoxGeometry(),
  material = new T.MeshBasicMaterial();
const group = new T.Group();
const mesh = () => new T.InstancedMesh(geometry, material, 1);
const visible = mesh(),
  hidden = mesh(),
  empty = mesh(),
  detached = mesh();
const shader = `
@group(0) @binding(0) var<storage,read_write> state: array<u32>;
@group(0) @binding(2) var<storage,read> control: array<u32>;
@group(0) @binding(3) var<storage,read_write> rows: array<u32>;
@group(0) @binding(4) var<storage,read_write> report: array<u32>;
@group(0) @binding(5) var<uniform> cfg: vec4u;
@compute @workgroup_size(1) fn main() {
  state[0] += cfg.x;
  state[1] += cfg.x * control[0];
  report[0] = state[0];
  report[1] = state[1];
  report[2] = cfg.z;
  if cfg.z == 0u { return; }
  for(var i=0u;i<16u;i++) { rows[i] = select(0u,0x3f800000u,i%5u==0u); }
  rows[12] = bitcast<u32>(f32(control[1])-1.0);
  rows[16] = (cfg.y<<24u)|0x66ccffu;
}`;
const jobs = [visible, hidden, empty, detached].map((m, i) =>
  new GpuKernel({
    shader,
    groups: 1,
    state: new Uint32Array(2),
    controls: new Uint32Array([2, i]),
    reportWords: 3,
  }).bind(m, i === 2 ? 0 : 1),
);
group.add(hidden);
other.add(group);
scene.add(visible, empty);
// Three copies event listeners before invoking them. Disposing from a prior
// listener must prevent the copied registration callback resurrecting work.
const transient = mesh();
let cancelled: GpuKernel;
transient.addEventListener('removed', () => cancelled.dispose());
scene.add(transient);
cancelled = new GpuKernel({ shader, groups: 1, state: new Uint32Array(2), reportWords: 3 })
  .bind(transient)
  .step();
scene.remove(transient);
scene.add(transient);
const probe: unknown[] = [];
Object.assign(globalThis, { __tideReplayProbe: probe });
const steps = [0, 1, 119, 1, ...Array(8).fill(100), 79, 0, 1, 0];
let frame = 0;
renderer.setAnimationLoop(() => {
  const i = frame++;
  if (i >= steps.length) {
    renderer.renderRetained(scene, camera);
    return;
  }
  // Hide via the mesh, then an ancestor, then the active camera layer.
  hidden.visible = i >= 3;
  group.visible = i < 3 || i >= 10;
  hidden.layers.set(i >= 10 && i < 13 ? 1 : 0);
  if (i === 3) jobs.forEach((k, j) => k.controls(new Uint32Array([5, j])));
  jobs.forEach((k, j) => k.step(steps[i], j === 2 && i < 13 ? 0 : 1));
  if (i === 0 || i === 4) {
    other.add(group);
    scene.add(group);
    renderer.flushSimulation(other);
    if (i && jobs[1].submittedTick === jobs[1].tick) throw Error('old scene submitted a moved job');
  }
  if (i === 2) {
    renderer.compile(scene, camera);
    if (jobs.some((k) => k.submittedTick !== 1)) throw Error('compile consumed pending steps');
  }
  renderer.flushSimulation(detached);
  renderer.flushSimulation(detached);
  if (i === 14) renderer.flushSimulation(scene);
  if (i === 13 || i === 14) {
    renderer.setRenderTarget(target);
    renderer.render(scene, second);
    renderer.setRenderTarget(null);
  }
  if (i % 2) renderer.render(scene, camera);
  else renderer.renderRetained(scene, camera);
  if (![0, 1, 2, 3, 12, 13, 14, 15].includes(i)) return;
  const row = {
    frame: i,
    requested: jobs.map((k) => k.tick),
    submitted: jobs.map((k) => k.submittedTick),
    reports: [] as number[][],
    error: '',
  };
  probe.push(row);
  jobs.forEach((k, j) =>
    k.readAsync().then(
      (data) => {
        row.reports[j] = Array.from(data);
      },
      (error) => {
        row.error = String(error);
      },
    ),
  );
});
