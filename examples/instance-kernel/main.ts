import * as THREE from '@tide3d/three';
import { GpuKernel } from '@tide3d/engine';

const renderer = new THREE.WebGLRenderer({ antialias: true });
document.body.appendChild(renderer.domElement);
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x030818);
const camera = new THREE.OrthographicCamera(-12, 12, 9, -9, 0.1, 80);
camera.up.set(0.35, 1, 0);
camera.position.set(0, 16, 22);
camera.lookAt(0, 0, 0);
function resize() {
  if (innerWidth < 1 || innerHeight < 1) return;
  const aspect = innerWidth / innerHeight;
  camera.top = Math.max(9, 12 / aspect);
  camera.right = camera.top * aspect;
  camera.left = -camera.right;
  camera.bottom = -camera.top;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
}
resize();
window.addEventListener('resize', resize);

THREE.MathUtils.seededRandom(42);
function spiral(count: number, color: number, size: number, radius: number, spread: number) {
  const stars = new THREE.InstancedMesh(
    new THREE.OctahedronGeometry(size),
    new THREE.MeshBasicMaterial({ color }),
    count,
  );
  scene.add(stars);
  const state = new Float32Array(4 * count);
  for (let i = 0; i < count; i++) {
    const jitter = (THREE.MathUtils.seededRandom() - 0.5) ** 3 * spread;
    state[4 * i + 3] = ((i % 3) + jitter) / 3;
  }
  return new GpuKernel({
    state,
    controls: new Float32Array([radius, count]),
    update: `
      let r = 0.3 + controls[0] * f32(i) / controls[1];
      let phase = fract(p.w + dt * 0.055);
      let angle = 6.2831853 * phase + 3.6 * log(1.0 + r);
      let height = r * 0.19 * sin(2.0 * angle + r * 0.7);
      p = vec4f(r * cos(angle), height, r * sin(angle), phase);
    `,
  }).bind(stars);
}

const arms = [
  spiral(18000, 0x2557a2, 0.034, 10.8, 2.8),
  spiral(10000, 0x69e6ff, 0.041, 10.4, 1.0),
  spiral(4500, 0xffaf69, 0.048, 5.8, 0.6),
  spiral(268, 0xfff8da, 0.074, 10.6, 3.4),
];

let last: number | undefined;
let pending = 1;
renderer.setAnimationLoop((ms) => {
  if (last !== undefined) pending += Math.min(100, Math.max(0, ms - last)) * 0.06;
  last = ms;
  const steps = Math.floor(pending);
  pending -= steps;
  if (steps) for (const arm of arms) arm.step(steps);
  renderer.renderRetained(scene, camera);
});
