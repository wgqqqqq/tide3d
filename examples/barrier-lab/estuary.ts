import * as T from '@tide3d/three';
import type { Level } from '@tide3d/engine';

// Each road is a row of navigable cells. The two crossings are 3 cells apart.
export function estuary(level: Level) {
  const root = level.root;
  const cube = level.own(new T.BoxGeometry());
  const pine = level.own(new T.ConeGeometry(1, 1, 6));
  const basalt = level.own(new T.DodecahedronGeometry(1));
  const disk = level.own(new T.CylinderGeometry(1, 1, 1, 20));
  const line = level.own(new T.TorusGeometry(1, 0.05, 5, 36));
  const swatches = new Map<number, T.Material>();
  function part(
    parent: T.Object3D,
    color: number,
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    d: number,
    shape: T.BufferGeometry = cube,
  ) {
    let mat = swatches.get(color);
    if (!mat) {
      mat = level.own(
        color < 0
          ? new T.MeshBasicMaterial({ color: -color })
          : new T.MeshStandardMaterial({ color, roughness: 0.85, flatShading: true }),
      );
      swatches.set(color, mat);
    }
    const o = new T.Mesh(shape, mat);
    o.position.set(x, y, z);
    o.scale.set(w, h, d);
    o.castShadow = o.receiveShadow = color > 0;
    parent.add(o);
    return o;
  }
  const rock = 0x354c66,
    wood = 0x7d4744,
    timber = 0xf8b755,
    pale = 0xffe0a2;
  const sea = 0x007c96;
  part(root, sea, 0, -1.02, 0, 80, 0.2, 60);
  for (let i = 0; i < 88; i++) {
    const x = Math.sin(i * 57.918) * 11,
      z = Math.cos(i * 7.24) * 9;
    part(root, i % 2 ? -0x1cb7bd : -0x70dad5, x, -0.91, z, 0.18 + (i % 6) * 0.12, 0.016, 0.04);
  }
  for (const side of [-1, 1]) {
    const x = side * 3.95;
    for (const [y, w, d, h, c] of [
      [-0.95, 5.55, 7.53, 0.19, -0x5bd3c4],
      [-0.63, 5.36, 7.38, 0.64, rock],
      [-0.25, 5.32, 7.3, 0.26, 0x996b5c],
      [-0.11, 5.48, 7.42, 0.24, 0x8cc766],
    ]) {
      part(root, c, x, y, 0, w, h, d - 0.74);
      for (const sign of [-1, 1]) part(root, c, x, y, sign * (d / 2 - 0.2), w - 0.82, h, 0.4);
    }
    for (let i = 0; i < 9; i++) {
      const tx = side * (1.72 + (i % 5) * 1.05),
        tz = i < 5 ? -2.48 - (i % 2) * 0.48 : 2.97;
      const size = 0.65 + ((i * 33) % 7) / 11;
      const copper = (i + (side + 1)) % 3 === 0;
      part(root, wood, tx, 0.23, tz, 0.14, 0.49, 0.14);
      for (let j = 0; j < 3; j++) {
        const r = (0.55 - j * 0.1) * size;
        const shade = copper ? [0xe35535, 0xff8536, 0xffbd3e] : [0x095c5c, 0x12896a, 0x48bd76];
        part(root, shade[j], tx, 0.17 + size * (0.48 + j * 0.34), tz, r, 0.91 * size, r, pine);
      }
      part(root, 0x799083, tx + 0.33, 0.06, tz + 0.12, 0.18, 0.22, 0.19, basalt);
    }
    for (let i = 1; i <= 5; i++) {
      for (const z of [-1, 2])
        part(root, i % 2 ? 0xffda8b : 0xf8c577, side * (i + 0.66), 0.045, z, 0.98, 0.075, 0.95);
    }
    // Connect the two docks along each shoreline.
    part(root, wood, side, -0.1, 0.5, 0.94, 0.21, 1.82);
    for (let n = 0; n < 6; n++)
      part(root, n % 2 ? timber : pale, side, 0.057, -0.25 + n * 0.3, 0.91, 0.1, 0.275);
    for (let i = 0; i < 20; i++) {
      const px = side * (1.5 + ((i * 23) % 20) / 4),
        pz = 0.39 + Math.cos(i * 6.77) * 0.62;
      part(root, i % 4 ? 0x45973f : 0xfff6b3, px, 0.1, pz, 0.11, 0.2, 0.11, pine);
    }
    for (const z of [-1, 2]) {
      for (const a of [-1, 1]) {
        part(root, wood, side * 1.28, -0.04, z + 0.58 * a, 0.16, 1.82, 0.16);
        part(root, pale, side * 1.28, 0.87, z + 0.58 * a, 0.2, 0.11, 0.2);
      }
    }
    part(root, rock, side * 5, 0.11, -1, 0.78, 0.2, 0.78, disk);
    const circle = part(
      root,
      side === 1 ? -0xffcc43 : -0x44fceb,
      side * 5,
      0.22,
      -1,
      0.65,
      0.65,
      0.6,
      line,
    );
    circle.rotation.x = Math.PI / 2;
  }
  for (const z of [-1, 2]) {
    part(root, wood, 0, -0.1, z, 3, 0.22, 1.21);
    for (let n = -4; n <= 4; n++)
      part(root, n % 2 === 0 ? timber : pale, n * 0.279, 0.065, z, 0.25, 0.1, 1.13);
  }
  for (const [z, bits] of [
    [-1, ['010', '101', '111', '101', '101']],
    [2, ['110', '101', '110', '101', '110']],
  ] as const) {
    const sign = new T.Group();
    sign.position.set(1.35, 1.16, z - 0.56);
    sign.rotation.set(-0.68, 0.28, 0.18);
    root.add(sign);
    part(sign, -0x102736, 0, 0, 0, 0.65, 0.79, 0.09);
    bits.forEach((row, y) =>
      [...row].forEach((bit, x) => {
        if (bit === '1')
          part(sign, -0xfff5ca, (x - 1) * 0.128, (2 - y) * 0.117, 0.055, 0.13, 0.119, 0.04);
      }),
    );
  }
  const end = part(root, -0xffde46, 5, 1, -1, 0.38, 0.58, 0.38, new T.OctahedronGeometry());
  level.own(end.geometry);
  part(root, -0xfff5ca, 5, 0.51, -1, 0.042, 0.59, 0.042);
  const courier = new T.Group();
  root.add(courier);
  // Tiny air mail robot, with two outriggers and an oversize letter satchel.
  part(courier, rock, 0, 0, 0, 0.76, 0.41, 0.66);
  part(courier, 0xf9f0d3, 0, 0.27, 0, 0.77, 0.22, 0.68);
  part(courier, -0x81ffff, 0, 0.04, 0.34, 0.39, 0.1, 0.03);
  part(courier, 0xff6931, 0, -0.35, 0, 0.52, 0.39, 0.52);
  part(courier, 0xffe580, 0, -0.35, 0, 0.11, 0.41, 0.54);
  for (const sx of [-1, 1]) {
    part(courier, 0xfba227, sx * 0.54, 0.07, 0, 0.21, 0.23, 0.21, disk);
    part(courier, -0x1ff8e5, sx * 0.54, -0.08, 0, 0.13, 0.08, 0.13, disk);
    part(courier, 0x334253, sx * 0.54, 0.25, 0, 0.32, 0.04, 0.32, disk);
  }
  const dots = Array.from({ length: 25 }, () =>
    part(root, -0x083853, 0, 0.159, 0, 0.155, 0.07, 0.155, disk),
  );
  for (const dot of dots) part(dot, -0xfff269, 0, 0.62, 0, 0.62, 0.38, 0.62, disk);
  function trace(path: [number, number][] | null) {
    dots.forEach((o, i) => {
      const cell = path?.[i + 1];
      o.visible = !!cell && i + 2 < (path?.length ?? 0);
      if (cell) o.position.set(cell[0] - 6, 0.168, cell[1] - 3);
    });
  }
  function gate(node: T.Object3D, first: boolean) {
    if (!first) {
      for (const j of [-1, 0, 1]) {
        part(node, 0xd83546, 0, 0, j * 0.42, 0.64, 1.26, 0.35);
        part(node, 0xffce73, 0, 0.66, j * 0.42, 0.66, 0.12, 0.38);
      }
    }
    part(node, 0x152c40, 0, 0.05, 0.69, 0.84, 0.77, 0.12);
    part(node, -0xff4b55, 0, 0.06, 0.76, 0.78, 0.7, 0.03);
    part(node, -0xfff3d4, 0, 0.06, 0.783, 0.45, 0.12, 0.04);
    part(node, -0xff4b55, 0, 0.58, 0, 0.22, 0.09, 0.17, disk);
  }
  return { gate, trace, courier, end };
}
