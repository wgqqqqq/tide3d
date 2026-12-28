// node tools/three/native/run.mjs macos tools/three/native/loader.ts --asset=reef.glb=examples/data/reef-crowd.glb
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

async function start() {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x083658);
  const camera = new THREE.PerspectiveCamera(40, innerWidth / innerHeight, 0.1, 80);
  camera.position.set(1, 0.6, 6);
  camera.lookAt(0, 0, 0);
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setSize(innerWidth, innerHeight);
  document.body.appendChild(renderer.domElement);
  const model = await new GLTFLoader().loadAsync('reef.glb');
  const sun = new THREE.DirectionalLight(0xffedce, 4);
  sun.position.set(1, 3, 5);
  scene.add(model.scene, sun, new THREE.AmbientLight(0xddeeff, 0.7));
  const mixer = new THREE.AnimationMixer(model.scene);
  mixer.clipAction(model.animations[0]).play();
  window.addEventListener('resize', () => {
    camera.aspect = innerWidth / innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(innerWidth, innerHeight);
  });
  renderer.setAnimationLoop((time: number) => {
    mixer.setTime(time * 0.001);
    renderer.render(scene, camera);
  });
}
start();
