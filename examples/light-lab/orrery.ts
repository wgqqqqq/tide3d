import * as T from '@tide3d/three';

// A brass orrery suspended above a porcelain dial. Shared geometry and
// materials belong to the permanent exhibit, not to the lighting preset.
export function orrery(scene: T.Scene) {
  scene.background = new T.Color(0x0b1b36);
  const coat = (color: number, metalness: number, roughness: number) =>
    new T.MeshStandardMaterial({ color, metalness, roughness });
  const brass = coat(0xffb457, 0.86, 0.24),
    porcelain = coat(0xb6cacc, 0.06, 0.57);
  const navy = coat(0x163659, 0.55, 0.26),
    lapis = coat(0x2098ac, 0.74, 0.21);
  const lit = (color: number) => new T.MeshBasicMaterial({ color });
  const mint = lit(0x64ffeb),
    sun = lit(0xffcb66),
    star = lit(0x75aaca);
  const box = new T.BoxGeometry(),
    orb = new T.SphereGeometry(1, 48, 32),
    disk = new T.CylinderGeometry(1, 1, 1, 96);
  const ring = new T.TorusGeometry(1, 0.027, 10, 96),
    line = new T.TorusGeometry(1, 0.006, 6, 96);
  function piece(
    geometry: T.BufferGeometry,
    material: T.Material,
    x: number,
    y: number,
    z: number,
    w = 1,
    h = w,
    d = w,
  ) {
    const mesh = new T.Mesh(geometry, material);
    mesh.position.set(x, y, z);
    mesh.scale.set(w, h, d);
    mesh.castShadow = mesh.receiveShadow = material instanceof T.MeshStandardMaterial;
    scene.add(mesh);
    return mesh;
  }
  for (let i = 0; i < 96; i++) {
    const size = i % 7 ? 0.025 : 0.055;
    piece(box, star, 16 * Math.sin(17 * i), 4.5 * Math.cos(14 * i) - 2, -10, size, size, size);
  }
  const deck = (m: T.Material, y: number, r: number, h: number) => piece(disk, m, 0, y, 0, r, h, r);
  deck(navy, -0.42, 5.1, 0.65);
  deck(brass, -0.2, 5.13, 0.13);
  deck(mint, -0.38, 5.12, 0.035);
  deck(porcelain, -0.08, 5, 0.16);
  deck(navy, 0.14, 1.22, 0.28);
  deck(brass, 0.29, 1.05, 0.08);
  deck(lapis, 0.39, 0.82, 0.16);
  deck(mint, 0.47, 0.75, 0.015);
  for (const r of [1.42, 2.75, 3.95, 4.54, 4.84])
    piece(line, brass, 0, 0.012, 0, r).rotation.x = Math.PI / 2;
  for (let i = 0; i < 60; i++) {
    const angle = (i * Math.PI) / 30,
      x = Math.sin(angle),
      z = Math.cos(angle);
    piece(box, navy, x * 4.26, 0.017, z * 4.26, 0.046, 0.025, i % 5 ? 0.18 : 0.45).rotation.y =
      angle;
    if (i % 5 === 0)
      piece(box, brass, x * 3.7, 0.041, z * 3.7, 0.16, 0.07, 0.16).rotation.y = angle + Math.PI / 4;
    if (i % 10 === 0) {
      const height = z < 0 ? 1.46 : 0.4;
      piece(disk, navy, x * 4.66, height * 0.5, z * 4.66, 0.24, height, 0.24);
      piece(disk, brass, x * 4.66, height, z * 4.66, 0.27, 0.12, 0.27);
      piece(orb, sun, x * 4.66, height + 0.15, z * 4.66, 0.135);
    }
  }
  const y = 2.25;
  piece(orb, lapis, 0, y, 0, 0.91);
  piece(ring, brass, 0, y, 0, 0.96).rotation.x = 1.05;
  piece(ring, mint, 0, y, 0, 0.99).rotation.x = 1.2;
  piece(ring, brass, 0, y, 0, 1.69).rotation.set(0.42, 0.54, 0.17);
  piece(line, sun, 0, y, 0, 1.82).rotation.set(0.42, 0.54, 0.17);
  const orbit = new T.Euler(1.6, 0, -0.16, 'ZXY');
  piece(ring, brass, 0, y, 0, 2.43).rotation.copy(orbit);
  piece(line, mint, 0, y, 0, 2.55).rotation.copy(orbit);
  for (const [angle, radius, material] of [
    [0.25, 0.35, brass],
    [2.56, 0.47, porcelain],
    [3.03, 0.14, mint],
    [4.65, 0.25, navy],
  ] as const) {
    const p = new T.Vector3(Math.cos(angle), Math.sin(angle), 0)
      .multiplyScalar(2.43)
      .applyEuler(orbit);
    piece(orb, material, p.x, y + p.y, p.z, radius);
  }
  const rim = new T.PointLight(0x4bdeff, 6);
  rim.position.set(1, 1, 1);
  scene.add(rim);
}
