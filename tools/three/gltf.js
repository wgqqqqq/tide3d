// One entry on all hosts. The asset import supplies a self-contained GLB as an ArrayBuffer.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import buffer from './reef-crowd.glb';

async function init() {
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setSize(innerWidth, innerHeight);
  document.body.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x064164);
  scene.fog = new THREE.Fog(0x064164, 9, 18);
  const aspect = innerWidth / innerHeight;
  const camera = new THREE.PerspectiveCamera(34, aspect, 0.1, 80);
  camera.position.set(-1.9, 0.7, Math.max(7.1, 10 / aspect));
  camera.lookAt(0, 0, 0);
  const sun = new THREE.DirectionalLight(0xffedce, 4.1);
  sun.position.set(-2, 4, 3);
  scene.add(sun, new THREE.AmbientLight(0xb6eaff, 0.56));

  const { scene: fish, animations } = await new GLTFLoader().parseAsync(buffer, '');
  fish.traverse((child) => {
    if (!child.isSkinnedMesh) return;
    const m = child.material;
    if (m.name === 'Ivory bands') {
      // Give the low-poly GLB the reef fish's bands with a tiny procedural map.
      const g = child.geometry,
        p = g.attributes.position;
      const uv = new THREE.BufferAttribute(new Float32Array(2 * p.count), 2);
      for (let i = 0; i < p.count; i++) {
        const y = p.getY(i);
        uv.setXY(i, (p.getX(i) + 2.5 + 0.17 * y - 0.19 * y * y) / 5, 0.5);
      }
      g.setAttribute('uv', uv);
      const rgba = new Uint8Array(128 * 4);
      for (let i = 0; i < 128; i++) {
        const d = Math.min(Math.abs(i - 38), Math.abs(i - 70), Math.abs(i - 100));
        rgba.set(
          d <= 3 ? [255, 252, 229, 255] : d <= 5 ? [30, 33, 58, 255] : [255, 122, 36, 255],
          4 * i,
        );
      }
      m.map = new THREE.DataTexture(rgba, 128, 1);
      m.map.colorSpace = THREE.SRGBColorSpace;
      m.map.needsUpdate = true;
    }
    if (m.name === 'Rayed fins') m.color.setHex(0xf64928);
  });
  scene.add(fish);
  const mixer = new THREE.AnimationMixer(fish);
  mixer.clipAction(animations[0]).play();

  // A low-poly reef, each layer drawn as one InstancedMesh.
  const random = () => THREE.MathUtils.seededRandom();
  THREE.MathUtils.seededRandom(824);
  const part = new THREE.Object3D();
  function scatter(geometry, material, count, place) {
    const mesh = new THREE.InstancedMesh(geometry, material, count);
    for (let i = 0; i < count; i++) {
      const color = place(i);
      part.updateMatrix();
      mesh.setMatrixAt(i, part.matrix);
      mesh.setColorAt(i, new THREE.Color(color));
    }
    scene.add(mesh);
    return mesh;
  }
  scatter(new THREE.IcosahedronGeometry(), new THREE.MeshStandardMaterial(), 90, (i) => {
    const x = (random() - 0.5) * 14;
    part.position.set(x, -3.2 + Math.abs(x) * 0.24, -random() * 7);
    part.scale.set(0.6 + random(), 0.5 + random(), 0.8);
    part.rotation.set(random(), random(), random());
    return [0x174467, 0x163652, 0x20616b][i % 3];
  });
  scatter(new THREE.ConeGeometry(1, 2, 6), new THREE.MeshStandardMaterial(), 70, (i) => {
    const x = (i % 2 ? -1 : 1) * (2.25 + random() * 2.3);
    const h = 0.45 + random() * (Math.abs(x) - 2.1);
    part.position.set(x, -2.4 + h * 0.5, 0.45 - random() * 1.7);
    part.scale.set(0.15, h, 0.08);
    part.rotation.set(0, 0, (random() - 0.5) * 0.8);
    return [0x0b8796, 0x21cba8, 0x278b90][i % 3];
  });
  const plankton = scatter(
    new THREE.IcosahedronGeometry(),
    new THREE.MeshBasicMaterial(),
    230,
    (i) => {
      part.position.set((random() - 0.5) * 15, random() * 10 - 5, -1 - random() * 8);
      part.scale.setScalar(0.006 + random() ** 3 * 0.045);
      return [0x54d9db, 0x2396b2, 0xbaf3fb][i % 3];
    },
  );
  renderer.setAnimationLoop((ms) => {
    const t = ms * 0.001;
    mixer.setTime(t);
    fish.position.set(-0.18 + 0.3 * Math.cos(t * 2), 0.18 + 0.16 * Math.sin(t * 2.8), 0);
    fish.rotation.set(0.08, 0.23 + 0.23 * Math.sin(t * 2.6), -0.07 * Math.cos(t * 2.8));
    plankton.position.y = Math.sin(t * 0.5);
    renderer.render(scene, camera);
  });
}
init();
