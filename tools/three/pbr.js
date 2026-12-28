// Kinetic orrery. All four hosts execute this same Three.js module.
import * as THREE from 'three';

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.shadowMap.enabled = true;
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
document.body.appendChild(renderer.domElement);
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x142339);
scene.fog = new THREE.Fog(0x142339, 12.0, 23.0);
const camera = new THREE.PerspectiveCamera(37, 1, 0.1, 100);
camera.position.set(5.5, 4.4, 8.5);
camera.lookAt(0, 1.94, 0);
function resize() {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
}
window.addEventListener('resize', resize);
resize();

const sun = new THREE.DirectionalLight(0xffebcd, 3.2);
sun.position.set(-4.5, 7, 4);
sun.castShadow = true;
sun.shadow.mapSize.set(1024, 1024);
Object.assign(sun.shadow.camera, { left: -5, right: 5, top: 5, bottom: -5, near: 0.1, far: 22 });
sun.shadow.normalBias = 0.015;
const rim = new THREE.PointLight(0x62dfff, 72);
rim.position.set(2, 4, -3);
const lamp = new THREE.PointLight(0xff9351, 22);
lamp.position.set(1, 2.1, 1.2);
scene.add(sun, rim, lamp, new THREE.HemisphereLight(0xcae4ff, 0x8385a8, 1.45));

function finish(color, metalness, roughness) {
  return new THREE.MeshStandardMaterial({ color, metalness, roughness });
}
const gold = finish(0xf8ac54, 0.57, 0.27);
const dark = finish(0x18384f, 0.33, 0.38);
const pearl = finish(0xfff3de, 0.1, 0.24);
const aqua = finish(0x08afa9, 0.24, 0.22);
const amber = finish(0xff6836, 0.21, 0.34);
amber.emissive.set(0xd53404);
amber.emissiveIntensity = 0.34;

function mesh(parent, geometry, material, y = 0) {
  const object = new THREE.Mesh(geometry, material);
  object.position.y = y;
  object.castShadow = object.receiveShadow = true;
  parent.add(object);
  return object;
}

const floor = mesh(scene, new THREE.PlaneGeometry(90, 90), finish(0x425874, 0, 0.82));
floor.rotation.x = -Math.PI / 2;
floor.castShadow = false;
function disc(radius, height, material, y) {
  return mesh(scene, new THREE.CylinderGeometry(radius, radius, height, 96), material, y);
}
disc(2.72, 0.26, dark, 0.13);
disc(2.65, 0.05, gold, 0.285);
disc(2.57, 0.14, dark, 0.38);
disc(2.12, 0.05, aqua, 0.475);
disc(2.025, 0.06, dark, 0.505);
disc(0.52, 0.19, gold, 0.63);
disc(0.12, 1.54, dark, 1.46);

const tick = new THREE.BoxGeometry(0.035, 0.035, 0.165);
for (let i = 0; i < 60; ++i) {
  const angle = (i / 60) * Math.PI * 2;
  const marker = mesh(scene, tick, i % 5 ? pearl : gold, 0.46);
  marker.position.set(2.34 * Math.sin(angle), 0.46, 2.34 * Math.cos(angle));
  marker.rotation.y = angle;
  if (i % 5 === 0) marker.scale.set(2, 1, 1.8);
}

const sphere = new THREE.SphereGeometry(1, 40, 24);
mesh(scene, sphere, amber, 2.51).scale.setScalar(0.74);
const rings = [1.1, 1.51, 1.97].map((radius, i) => {
  const ring = mesh(
    scene,
    new THREE.TorusGeometry(radius, 0.055, 16, 96),
    [pearl, aqua, gold][i],
    2.51,
  );
  const planet = mesh(ring, sphere, [aqua, gold, pearl][i]);
  planet.position.x = radius;
  planet.scale.setScalar([0.19, 0.26, 0.32][i]);
  const counterweight = mesh(ring, sphere, gold);
  counterweight.position.x = -radius;
  counterweight.scale.setScalar(0.105);
  return ring;
});
renderer.setAnimationLoop((ms) => {
  const t = ms / 1000;
  rings[0].rotation.set(0.61, -0.2 + 0.44 * t, 3.54 + 0.95 * t);
  rings[1].rotation.set(1.06, -0.53 - 0.24 * t, 0.18 - 0.6 * t);
  rings[2].rotation.set(-0.38, 1.18 + 0.23 * t, 0.55 + 0.73 * t);
  lamp.position.set(1.65 * Math.sin(t), 2.2, 1.65 * Math.cos(t));
  renderer.render(scene, camera);
});
