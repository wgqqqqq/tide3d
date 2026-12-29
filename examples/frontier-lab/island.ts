import * as T from '@tide3d/three';

const box = new T.BoxGeometry();
const wood = new T.CylinderGeometry(0.1, 0.1, 1, 8);
const pine = new T.ConeGeometry(1, 1, 7);
const rock = new T.DodecahedronGeometry(1, 0);
const disc = new T.CylinderGeometry(1, 1, 1, 12);
const colors = new Map<number, T.MeshStandardMaterial>();
function part(
  root: T.Object3D,
  color: number,
  x: number,
  y: number,
  z: number,
  w: number,
  h: number,
  d: number,
  shape: T.BufferGeometry = box,
) {
  if (!colors.has(color)) colors.set(color, new T.MeshStandardMaterial({ color, roughness: 0.84 }));
  const mesh = new T.Mesh(shape, colors.get(color)!);
  mesh.position.set(x, y, z);
  mesh.scale.set(w, h, d);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  root.add(mesh);
  return mesh;
}

export function lodge() {
  const home = new T.Group();
  part(home, 0x573b45, 0, 0.08, 0, 3.3, 0.22, 2.25);
  for (let i = 0; i < 6; i++) {
    const color = i % 2 ? 0xb45432 : 0xe68146;
    part(home, color, 0, 0.27 + i * 0.235, 0, 3, 0.22, 1.92);
  }
  for (const k of [-1, 1]) {
    part(home, 0x342e42, k * 0.97, 1, 0.99, 0.83, 0.78, 0.12);
    for (const j of [-1, 1]) part(home, 0xffc968, k * 0.97 + j * 0.17, 1, 1.06, 0.28, 0.59, 0.04);
    part(home, 0x622f32, k * 1.49, 0.83, 1, 0.15, 1.59, 0.13);
    part(home, 0x013a48, 0, 1.97, k * 0.65, 3.58, 0.23, 1.64).rotation.x = k * 0.55;
    for (let j = -5; j <= 5; j++)
      part(home, 0x076270, j * 0.305, 2.09, k * 0.64, 0.272, 0.1, 1.48).rotation.x = k * 0.55;
  }
  part(home, 0x21434a, 0, 2.52, 0, 3.67, 0.16, 0.17);
  part(home, 0x533437, 0, 0.76, 1.02, 0.67, 1.39, 0.12);
  part(home, 0xd7aa58, 0.18, 0.8, 1.12, 0.09, 0.09, 0.09, rock);
  part(home, 0x6e4a43, -1, 2.35, -0.43, 0.38, 1.1, 0.36);
  part(home, 0xcfa680, -1, 2.93, -0.43, 0.52, 0.14, 0.49);
  return home;
}

export function shore(scene: T.Scene) {
  scene.background = new T.Color(0x398ba3);
  const light = new T.DirectionalLight(0xffe1b6, 3.1);
  light.position.set(-7, 10, 5);
  light.castShadow = true;
  Object.assign(light.shadow.camera, {
    left: -9,
    right: 9,
    top: 9,
    bottom: -9,
    near: 0.1,
    far: 34,
  });
  light.shadow.camera.updateProjectionMatrix();
  scene.add(light, new T.HemisphereLight(0xfff6ef, 0xb6bddd, 1.55));
  part(scene, 0x197c9c, 10, -0.98, 0, 90, 0.3, 90).castShadow = false;
  for (const x of [0, 20]) {
    const island = new T.Group();
    island.position.x = x;
    scene.add(island);
    const winter = x > 0;
    part(island, 0x4ec3bd, 0, -0.8, 0, 6.7, 0.1, 5.4, disc);
    part(island, 0x7b615c, 0, -0.49, 0, 6.1, 0.68, 4.95, disc);
    part(island, winter ? 0xabccd4 : 0xe6bd77, 0, -0.2, 0, 6, 0.25, 4.9, disc);
    part(island, winter ? 0xd4ebe5 : 0x98ba56, 0, -0.08, 0, 5.8, 0.16, 4.68, disc);
    for (let i = 0; i < 48; i++) {
      const a = (i * Math.PI) / 24;
      const fx = Math.cos(a),
        fz = Math.sin(a);
      part(
        island,
        0x8a8580,
        fx * 5.84,
        -0.43,
        fz * 4.85,
        0.39,
        0.48 + 0.15 * Math.sin(i * 7),
        0.39,
        rock,
      );
      const r = 7 + 2 * Math.cos(3 * a) + 0.6 * Math.sin(i * 37);
      part(island, 0x89deda, fx * (r + 1), -0.81, fz * r, 0.72, 0.024, 0.071).rotation.y = 0.5;
    }
    for (const [px, pz, h] of [
      [-3.6, -0.4, 1],
      [-4, -2, 1.45],
      [-2.7, -2.2, 0.67],
      [2.5, -2.4, 0.92],
      [3.9, -1.8, 0.7],
      [4.4, -0.3, 1.1],
      [-3.8, 1.25, 0.64],
      [3.35, 1.8, 0.55],
    ]) {
      part(island, 0x593b3c, px, h * 0.46, pz, 1.6, h, 1.6, wood);
      for (let j = 0; j < 3; j++) {
        const r = (0.92 - 0.15 * j) * h;
        part(
          island,
          (winter ? [0x255461, 0x508881, 0xe0f8ff] : [0x125749, 0x248357, 0x5bab62])[j],
          px,
          h * (1.15 + 0.49 * j),
          pz,
          r,
          h * 1.57,
          r,
          pine,
        );
      }
    }
    for (let i = 0; i < 10; i++) part(island, 0xda9552, 0, 0.04, 1.28 + i * 0.34, 1.13, 0.1, 0.29);
    for (const side of [-1, 1]) {
      for (let j = 0; j < 4; j++)
        part(island, 0xfceab3, side * 1.78, 0.035, j * 0.89 - 1.32, 0.065, 0.045, 0.63);
      for (let j = 0; j < 5; j++)
        part(island, 0xfceab3, j * 0.71 - 1.42, 0.035, side * 1.41, 0.52, 0.045, 0.06);
    }
    for (let i = 0; i < 32; i++) {
      const px = (i % 2 ? 1 : -1) * (1.58 + 0.87 * Math.abs(Math.sin(i * 27))),
        pz = -2.73 + (5.39 * (i % 17)) / 17;
      part(
        island,
        winter ? 0x6885bb : i % 3 ? 0xffc427 : 0xff6533,
        px,
        0.1,
        pz,
        0.1,
        0.14,
        0.1,
        rock,
      );
    }
  }
  return light;
}
