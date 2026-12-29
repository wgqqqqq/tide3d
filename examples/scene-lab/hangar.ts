import * as T from '@tide3d/three';

// The viewing platform belongs to the application. Only its exhibits are replaced.
export function hangar(scene: T.Scene) {
  scene.background = new T.Color(0x091327);
  const key = new T.DirectionalLight(0xffedd9, 3.2);
  key.position.set(-5, 6, 3);
  const edge = new T.PointLight(0x90b6ff, 65);
  edge.position.set(4, 3, -3);
  scene.add(key, edge, new T.HemisphereLight(0xe9ecff, 0x5485dd, 1.6));
  const steel = new T.MeshStandardMaterial({ color: 0x253452, metalness: 0.36, roughness: 0.7 });
  const flat = (color: number) => new T.MeshBasicMaterial({ color });
  const dark = flat(0x0b1730),
    cyan = flat(0x42fbdc),
    blue = flat(0x335886),
    amber = flat(0xffaf49);
  const box = new T.BoxGeometry();
  function mesh(shape: T.BufferGeometry, mat: T.Material, x: number, y: number, z: number) {
    const part = new T.Mesh(shape, mat);
    part.position.set(x, y, z);
    scene.add(part);
    return part;
  }
  function disc(r: number, y: number, mat: T.Material) {
    mesh(new T.CylinderGeometry(r, r, 0.16, 64), mat, 0, y, 0);
  }
  mesh(box, steel, 0, -0.6, 0).scale.set(32, 0.1, 20);
  for (let x = -8; x <= 8; x++) {
    mesh(box, blue, x, -0.54, 0).scale.set(0.012, 0.01, 18);
    mesh(box, blue, 0, -0.54, x).scale.set(18, 0.01, 0.012);
  }
  disc(4.5, -0.47, dark);
  disc(4.2, -0.35, blue);
  disc(4.13, -0.27, dark);
  disc(3.96, -0.16, steel);
  disc(3.72, -0.08, dark);
  disc(2.25, 0.02, cyan);
  disc(2.17, 0.04, steel);
  disc(1.77, 0.11, dark);
  for (let i = 0; i < 48; i++) {
    const a = (i * Math.PI) / 24;
    const marker = mesh(box, i % 4 ? blue : amber, Math.sin(a) * 2.85, 0.02, Math.cos(a) * 2.85);
    marker.scale.set(0.05, 0.02, i % 4 ? 0.14 : 0.27);
    marker.rotation.y = a;
  }
  for (const side of [-1, 1]) {
    for (let i = 0; i < 8; i++) {
      const x = side * (5.1 + i * 0.51);
      mesh(box, steel, x, 1, -3).scale.set(0.18, 7, 0.4);
      mesh(box, cyan, x, 0.3 + i * 0.4, -2.79).scale.set(0.08, 1.14, 0.02);
    }
  }
  for (const radius of [2.94, 3.18, 3.24]) {
    mesh(new T.TorusGeometry(radius, radius === 3.18 ? 0.035 : 0.016, 6, 96), blue, 0, 1.5, -4);
  }
}
