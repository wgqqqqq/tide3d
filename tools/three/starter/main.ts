import * as THREE from 'three';

const renderer = new THREE.WebGLRenderer({ antialias: true });
document.body.appendChild(renderer.domElement);
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x10243b);
const camera = new THREE.PerspectiveCamera(48, 1, 0.1, 100);
camera.position.set(2.4, 2.4, 4);
camera.lookAt(0, 0, 0);
const knot = new THREE.Mesh(
  new THREE.TorusKnotGeometry(1, 0.32, 192, 24),
  new THREE.MeshStandardMaterial({ color: 0x38ebd4, metalness: 0.18, roughness: 0.26 }),
);
const sun = new THREE.DirectionalLight(0xffedc6, 4);
sun.position.set(2, 3, 4);
scene.add(knot, sun, new THREE.AmbientLight(0xbcddff, 0.55));

function resize(): void {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
}
window.addEventListener('resize', resize);
resize();
renderer.setAnimationLoop((ms: number) => {
  knot.rotation.set(ms * 0.00034, ms * 0.00058, 0);
  renderer.render(scene, camera);
});
