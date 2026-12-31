import * as T from '@tide3d/three';
import { Panels, grain, lamp, patch, type XYZ } from '../apex-drive/surface';
import { weathering } from './surfaces';
import { neonBoard } from '../neon-rain/materials';
import { stencil } from './markings';

const paint = (color: number, metalness = 0.19, roughness = 0.48) =>
  new T.MeshStandardMaterial({ color, metalness, roughness });
const grunge = weathering();
const iron = paint(0x253245),
  steel = paint(0x526471),
  chalk = paint(0xd3cabc),
  red = new T.MeshStandardMaterial({ color: 0x9e3817, map: grunge }),
  yellow = paint(0xe49628),
  coal = paint(0x10151d),
  glass = paint(0x1a3147, 0.69, 0.15),
  concrete = new T.MeshStandardMaterial({ color: 0xa69e8a, map: grunge });
const amber = lamp(0xff8f39, 2.9),
  jade = lamp(0x4bffe7, 3.4),
  ice = lamp(0xa5eaff, 2.1),
  tail = lamp(0xff1208, 4.8),
  warm = lamp(0xffce80, 3.4);
const label = stencil('TIDE', 0xe5e1cd, 0x142433),
  white = stencil('PORT-07', 0x102328, 0xd5cbad);

export function generator(seed: number) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}
export function beam(p: Panels, m: T.Material, a: XYZ, b: XYZ, w: number, h = w) {
  const d = new T.Vector3(...b).sub(new T.Vector3(...a));
  const g = new T.BoxGeometry(w, h, d.length());
  g.applyQuaternion(new T.Quaternion().setFromUnitVectors(new T.Vector3(0, 0, 1), d.normalize()));
  p.add(m, g.translate((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2));
}
export const finishes = {
  iron,
  steel,
  chalk,
  yellow,
  concrete,
  amber,
  tail,
  coal,
  warm,
  jade,
  ice,
};
export function crane(p: Panels, x = 0, z = 0, s = 1) {
  const b = p.box.bind(p);
  const mast = x + s * 1.5;
  for (const j of [-1, 1]) {
    b(steel, [x + j * 4.5, 0.32, z], [1.07, 0.59, 9.3]);
    b(iron, [x + j * 4.5, 0.47, z], [1.27, 0.124, 9.45]);
    b(red, [x + j * 3.1, 7.3, z], [0.46, 0.59, 5.22]);
    for (const r of [-1, 1]) {
      b(yellow, [x + j * 4.5, 0.68, z + r * 4.41], [1.03, 0.47, 0.43]);
      beam(p, iron, [x + j * 3.1, 7.3, z + r * 2.43], [x + j * 1.43, 13.5, z - r * 1.29], 0.145);
    }
    b(steel, [x + s * 7, 16.16, z + j * 1.43], [43, 0.06, 0.067]);
    for (let i = -6; i <= 13; i++)
      b(iron, [x + s * i * 2, 15.78, z + j * 1.43], [0.082, 0.88, 0.085]);
    b(iron, [x + s * 13 + j * 1.72, 11, z], [0.054, 6, 0.058]);
  }
  for (const i of [-1, 1]) {
    const dz = z + i * 1.35;
    for (const j of [-1, 1]) {
      beam(p, red, [x + j * 4.5, 0, z + 3.6 * i], [x + j * 1.2, 14, dz], 0.72, 0.82);
      beam(p, red, [x + j * 1.2, 14, dz], [mast, 25, dz], 0.43);
      beam(p, iron, [mast, 25, dz], [x - s * 10, 14, dz], 0.09);
      beam(p, iron, [mast, 25, dz], [x + s * 27, 15, dz], 0.09);
    }
    beam(p, red, [x - 4, 1, z + 3.6 * i], [x + 4, 1, z + 3.6 * i], 0.76);
    b(red, [x + s * 7, 14, dz], [43, 0.76, 0.64]);
    b(red, [x + s * 7, 15.3, dz], [43, 0.16, 0.18]);
    for (let j = -7; j < 14; j++) {
      beam(p, red, [x + s * j * 2, 14.2, dz], [x + s * (2 * j + 1), 15.3, dz], 0.12);
      beam(p, red, [x + s * (2 * j + 1), 15.3, dz], [x + s * (2 * j + 2), 14.2, dz], 0.12);
    }
    b(iron, [x + s * 13, 11, dz], [0.06, 6, 0.06]);
    b(tail, [mast, 25.2, dz], [0.24, 0.22, 0.24]);
    b(warm, [x - s * 14, 14, dz], [0.58, 0.32, 0.7]);
    for (let j = -2; j <= 2; j++) b(warm, [x + s * j * 5, 13.54, dz], [0.78, 0.12, 0.38]);
  }
  p.add(white, new T.PlaneGeometry(4.5, 1.18).translate(x - s * 8, 15.8, z + 1.88));
  b(chalk, [x - s * 8, 15.8, z], [6.5, 2.9, 3.6]);
  b(iron, [x - s * 8, 15.8, z + 1.82], [5.7, 0.74, 0.08]);
  b(red, [x + s * 13, 8, z], [5, 0.47, 3]);
  b(iron, [mast, 24.9, z], [1, 0.3, 3.2]);
  b(chalk, [x - s * 3, 12.4, z], [3, 2.3, 3.4]);
  b(glass, [x - s * 3, 12.6, z], [3.1, 1.45, 3.48]);
}
function tower(color: number) {
  const random = generator(color);
  const w = 128,
    h = 256,
    data = new Uint8Array(w * h * 4);
  for (let j = 0; j < 32; j++)
    for (let i = 0; i < 16; i++) {
      const r = random(),
        bank = (j * 7 + (i >> 2) * 3 + color) % 11;
      const v =
        bank === 1 || r > 0.95
          ? [235, 154, 75]
          : bank === 5 || r > 0.87
            ? [78, 168, 202]
            : [3, 8, 14];
      for (let u = 0; u < 8; u++)
        for (let k = 0; k < 8; k++) {
          const n = ((j * 8 + k) * w + i * 8 + u) * 4;
          if (u > 0 && k > 1) {
            const light = (k === 7 ? 0.99 : 0.19 + 0.28 * r) * (u === 1 ? 0.42 : 1);
            for (let c = 0; c < 3; c++) data[n + c] = v[c] * light;
          }
          data[n + 3] = 255;
        }
    }
  const tex = new T.DataTexture(data, w, h);
  tex.generateMipmaps = true;
  tex.minFilter = T.LinearMipmapLinearFilter;
  tex.magFilter = T.LinearFilter;
  tex.needsUpdate = true;
  return new T.MeshStandardMaterial({
    color,
    metalness: 0.49,
    roughness: 0.29,
    emissiveMap: tex,
    emissive: 0xffe0ae,
    emissiveIntensity: 0.73,
  });
}
const mats = [tower(0x243848), tower(0x3a414c), tower(0x28455c), tower(0x57515a)];
export function towerBlock(p: Panels, x = 0, z = 0, h = 42, w = 15, id = 0) {
  const m = mats[id % 4];
  p.box(m, [x, h / 2 - 2, z], [w, h + 4, w * 0.86]);
  p.box(steel, [x, h + 0.3, z], [w * 1.02, 0.58, w * 0.9]);
  if (id % 3 === 0) {
    p.box(iron, [x, h + 1.7, z], [w * 0.65, 3, w * 0.64]);
    p.box(steel, [x, h + 5, z], [0.15, 9, 0.15]);
    p.box(tail, [x, h + 9.5, z], [0.28, 0.28, 0.28]);
  }
  if (id % 4 === 0) {
    p.box(id % 8 === 0 ? ice : amber, [x, h - 1.6, z], [w * 1.01, 0.34, w * 0.87]);
    p.box(ice, [x + w * 0.48, h * 0.51, z + w * 0.435], [0.26, h * 0.96, 0.18]);
  }
  for (const side of [-1, 1]) {
    p.box(iron, [x + side * 0.44 * w, h * 0.5, z], [0.37, h, w * 0.88]);
    p.box(iron, [x, h * 0.5, z + side * w * 0.4], [w * 1.02, h, 0.32]);
  }
}
export function bridgeTower(p: Panels, z = 0) {
  for (const s of [-1, 1]) {
    beam(p, chalk, [10.8 * s, -3, z], [3.9 * s, 43, z], 1.48, 2.1);
    beam(p, steel, [10.8 * s, -3, z + 1], [3.9 * s, 43, z + 1], 0.52, 0.18);
    beam(p, amber, [10.55 * s, 0, z + 1.11], [4.1 * s, 42.5, z + 1.11], 0.082);
    p.box(tail, [s * 3.9, 43.4, z], [0.36, 0.38, 0.5]);
    for (let i = 0; i < 11; i++)
      for (const side of [-1, 1])
        beam(
          p,
          steel,
          [s * (4.2 + i * 0.32), 41 - i * 2.16, z],
          [s * 9.86, 0.48, z + side * (75 - 5.73 * i)],
          0.102,
        );
  }
  p.box(chalk, [0, 28, z], [12.4, 1.76, 1.8]);
  p.box(iron, [0, 27.94, z + 0.92], [11.9, 1, 0.14]);
  for (let i = -2; i <= 2; i++) p.box(ice, [i * 2.2, 27.96, z + 1.02], [1.4, 0.12, 0.09]);
}
const colors = [0x873e2a, 0x234054, 0x516370, 0xa1844d, 0x2a574f, 0x603e32].map(
  (color) => new T.MeshStandardMaterial({ color, map: grunge, roughness: 0.64, metalness: 0.22 }),
);
export function container(p: Panels, x = 0, y = 1.26, z = 0, variant = 0, logo = 1) {
  const m = colors[variant % colors.length];
  p.box(m, [x, y, z], [2.5, 2.52, 9.2]);
  for (const s of [-1, 1]) {
    for (let k = -10; k <= 10; k++) p.box(m, [x - s * 1.26, y, z + k * 0.42], [0.103, 2.32, 0.14]);
    if (logo)
      p.add(
        logo === 1 ? label : white,
        new T.PlaneGeometry(3.42, 0.82).rotateY(-s * 1.57079633).translate(x - s * 1.323, y, z),
      );
  }
  for (const k of [-1, 1]) {
    p.box(iron, [x, y + k * 1.21, z], [2.63, 0.087, 9.3]);
    p.box(steel, [x + k * 0.62, y, z + 4.64], [0.056, 2.47, 0.07]);
  }
  for (const u of [-1, 1]) {
    p.box(iron, [x + u * 1.21, y, z + 4.61], [0.094, 2.48, 0.11]);
    p.box(yellow, [x + u * 1.1, y + 0.99, z + 4.68], [0.1, 0.32, 0.052]);
  }
  p.box(chalk, [x + 0.52, y + 0.57, z + 4.64], [0.73, 0.22, 0.04]);

  for (const s of [-1, 1]) {
    p.box(steel, [x + s * 0.22, y, z + 4.646], [0.063, 2.34, 0.064]);
    p.box(iron, [x + s * 0.425, y - 0.315, z + 4.691], [0.48, 0.078, 0.075]);
    for (const t of [-1, 1])
      p.box(steel, [x + s * 1.15, y + t * 0.73, z + 4.69], [0.27, 0.085, 0.072]);
  }
}
export function streetLight(p: Panels, z = 0, s = 1, lit = true) {
  for (let i = 0; i < 4; i++)
    p.box(i % 2 ? yellow : coal, [s * 9.31, 0.41 + i * 0.178, z], [0.368, 0.173, 0.36]);
  p.box(steel, [s * 9.31, 0.117, z], [0.513, 0.234, 0.53]);
  p.box(steel, [s * 9.31, 2.59, z], [0.408, 0.129, 0.41]);
  p.box(coal, [s * 6.71, 8.86, z], [2, 0.197, 0.381]);
  p.box(iron, [s * 9.31, 4.45, z], [0.17, 8.9, 0.17]);
  p.box(steel, [s * 9.31, 1.3, z], [0.34, 2.58, 0.34]);
  beam(p, iron, [s * 9.31, 7.46, z], [s * 7.61, 8.92, z], 0.141);
  p.box(iron, [s * 7.64, 8.92, z], [3.5, 0.175, 0.26]);
  p.box(warm, [s * 6.69, 8.8, z], [1.8, 0.079, 0.215]);
  if (lit) p.box(s === 1 ? jade : amber, [s * 9.2, 5.07, z], [0.17, 2.84, 0.22]);
}
export function gantry(p: Panels, z = 0, closeRight = false) {
  for (const s of [-1, 1]) {
    p.box(steel, [s * 9.45, 4.35, z], [0.43, 8.7, 0.45]);
    p.box(iron, [0, 7.85 + s * 0.64, z], [19.1, 0.15, 0.49]);
    for (let i = 0; i < 8; i++)
      beam(p, steel, [s * i * 1.15, 7.23, z], [s * (i + 0.5) * 1.15, 8.49, z], 0.09);
    for (const x of [2.15, 6.45]) {
      const closed = s > 0 && closeRight;
      p.box(coal, [s * x, 7.86, z + 0.24], [1.78, 1.61, 0.32]);
      for (const j of [-1, 1])
        p.box(
          closed ? tail : jade,
          [s * x + (closed ? 0 : j * 0.3), 7.88, z + 0.42],
          [0.154, closed ? 1.42 : 0.9, 0.05],
          [0, 0, closed ? j * 0.79 : -j * 0.79],
        );
    }
  }
  p.box(iron, [0, 8.71, z], [19.38, 0.23, 1.36]);
  for (let j = -4; j <= 4; j++) p.box(warm, [2 * j, 8.52, z + 0.62], [0.65, 0.08, 0.11]);
}
const neon = ['中心', '雨巷', '夜市', '北口', '月光'].map((w, i) =>
  neonBoard(w, [0x32efff, 0xf02766, 0xff8030, 0xf64221, 0x6efdee][i]),
);
export function arcade(signs: Panels, z = 0, side = 1, i = 0) {
  const random = generator(417 + i * 893 + side * 463);
  const tint = [warm, ice, amber, jade][(i + (side > 0 ? 1 : 0)) % 4];
  const canopy = 3.6 + random() * 1.22;
  const front = 11.7 + random() * 0.81;
  const x = side * (10.6 + random() * 1.8),
    size = 0.51 + random() * 0.58;
  const y = canopy + size * 3 + 0.2 + random() * 3.7;
  if (i % 4 !== (side > 0 ? 1 : 2)) {
    signs.box(iron, [x, y, z], [3.15 * size, 6.28 * size, 0.39]);
    signs.add(
      neon[(i + (side > 0 ? 0 : 2)) % 5],
      new T.PlaneGeometry(3 * size, 6 * size).translate(x, y, z + 0.21),
    );
    for (const r of [-1, 1]) {
      signs.box(steel, [x + side * 2.6, y + r * 2.2 * size, z], [5.2, 0.16, 0.21]);
      signs.box(tint, [x + r * 1.53 * size, y, z + 0.21], [0.045, 6.21 * size, 0.05]);
    }
  }
  // A recessed arcade, several layers behind the shopfront and a projecting canopy.
  signs.box(glass, [side * (front + 2), canopy / 2, z], [4, canopy, 17.98]);
  signs.box(i % 2 ? iron : concrete, [side * 13, canopy, z], [5.9, 0.33, 18]);
  signs.box(steel, [side * 10.01, canopy + 0.12, z], [0.12, 0.18, 18]);
  signs.box(tint, [side * 10.03, canopy - 0.14, z], [0.082, 0.066, 17.8]);
  for (let j = -2; j <= 2; j++) {
    const dz = z + j * 3.6;
    const shutter = random() < 0.24;
    signs.box(
      i % 3 ? iron : concrete,
      [side * 10.57, canopy * 0.5, dz + 1.8],
      [0.36, canopy, 0.39],
    );
    signs.box(iron, [side * (front - 0.13), canopy * 0.5, dz + 1.8], [0.31, canopy, 0.19]);
    signs.box(steel, [side * (front - 0.19), 0.38, dz], [0.33, 0.72, 3.57]);
    if (shutter) {
      for (let k = 0; k < 13; k++)
        signs.box(steel, [side * (front - 0.08), 0.8 + k * 0.201, dz], [0.18, 0.177, 3.52]);
    } else {
      signs.box(
        j % 2 ? warm : tint,
        [side * (front - 0.1), canopy - 0.63, dz],
        [0.19, 0.105, 3.37],
      );
      signs.box(tint, [side * (front - 0.08), 1.08, dz], [0.24, 0.05, 3.36]);
      for (let k = -1; k < 2; k++)
        signs.box(steel, [side * (front - 0.21), canopy / 2, dz + 1.1 * k], [0.14, canopy, 0.069]);
      for (let k = 0; k < 4; k++)
        signs.box(iron, [side * (front - 0.14), canopy - 1.41 + k * 0.153, dz], [0.31, 0.07, 3.56]);
      signs.box(tint, [side * 10.57, canopy - 0.54, dz + 2.01], [0.19, 0.48, 0.16]);
    }
  }
  for (let k = 0; k < 2; k++) {
    const floor = canopy + 1.54 + k * 3.11;
    signs.box(steel, [side * 14, floor - 1.32, z], [3.94, 0.16, 18]);
    for (let j = -2; j <= 2; j++) {
      signs.box(iron, [side * 12.13, floor, z + j * 3.6], [0.16, 2.56, 0.17]);
      if (random() < 0.6)
        signs.box(tint, [side * 12.16, floor + 0.91, z + j * 3.6 + 1.81], [0.082, 0.054, 3.15]);
    }
  }

  signs.box(glass, [side * 14.1, canopy + 3.08, z], [3.68, 6.18, 17.97]);
  signs.box(steel, [side * 14, canopy + 6.22, z], [4.12, 0.17, 18]);
  for (let j = -2; j <= 2; j++) {
    for (let k = 0; k < 2; k++) {
      signs.box(
        steel,
        [side * 12.21, canopy + 1.61 + k * 3.11, z + j * 3.6 + 1.8],
        [0.105, 2.76, 0.059],
      );
      signs.box(iron, [side * 12.2, canopy + 1.06 + k * 3.11, z + j * 3.6], [0.11, 0.16, 3.6]);
    }
  }
}
export function freighter(ship: Panels, x = 0, z = 0, side = 1) {
  const hull = paint(0x152534, 0.26, 0.55);
  hull.side = T.DoubleSide;
  const breadth = (u: number) => 6 * (1 - 0.74 * Math.pow(Math.abs(u), 12));
  ship.add(
    hull,
    patch(1, 48, (u, v) => [(2 * u - 1) * breadth(2 * v - 1) + x, 0.17, z + 39 * (2 * v - 1)]),
  );
  for (const s of [-1, 1]) {
    ship.add(
      hull,
      patch(1, 48, (u, v) => [
        s * breadth(2 * v - 1) * (1 - 0.21 * u) + x,
        0.17 - u * 4,
        z + (39 - 3 * u) * (2 * v - 1),
      ]),
    );
    ship.box(hull, [x, -1.54, z + s * 37.6], [3.45, 4.57, 0.18], [s * 0.643, 0, 0]);
    for (const h of [0.18, 0.58, 0.94]) {
      ship.line(
        h === 0.18 ? red : steel,
        Array.from(
          { length: 33 },
          (_, j) => [x + s * breadth((j - 16) / 16), h, z + (39 * (j - 16)) / 16] as XYZ,
        ),
        h === 0.18 ? 0.119 : 0.036,
      );
    }
    for (let j = -12; j <= 12; j++)
      ship.box(steel, [x + s * breadth(j / 12), 0.59, z + j * 3.25], [0.071, 0.87, 0.071]);
    for (let j = 0; j < 3; j++) {
      ship.box(iron, [x + s * 5.01, 1.86 + j * 1.64, z + 23], [0.19, 0.72, 7.8]);
      for (let k = 0; k < 4; k++)
        ship.box(warm, [x + s * 5.12, 2 + j * 1.64, z + 20 + k * 1.86], [0.053, 0.17, 0.98]);
    }
  }
  for (let j = 0; j < 3; j++) ship.box(chalk, [x, 1 + j * 1.62, z + 23], [11, 0.22, 8.8]);
  for (let j = -3; j <= 3; j++) ship.box(chalk, [x + j * 1.53, 6.6, z + 27.29], [0.16, 0.59, 0.1]);
  ship.box(steel, [x, 10.6, z + 23], [5.9, 0.16, 0.21]);
  for (const s of [-1, 1]) beam(ship, iron, [x, 11.2, z + 23], [x + s * 5, 7.2, z + 26], 0.047);
  ship.box(chalk, [x, 9.8, z + 23], [2.55, 0.52, 0.57]);
  ship.box(chalk, [x, 2.67, z + 23], [10, 6.9, 8]);
  ship.box(chalk, [x, 6.51, z + 23], [12, 1.3, 8.4]);
  ship.box(glass, [x, 6.65, z + 23], [12.1, 0.47, 8.5]);
  ship.box(steel, [x, 9, z + 23], [0.29, 5, 0.27]);
  ship.box(tail, [x, 11.64, z + 23], [0.26, 0.35, 0.26]);
  ship.box(red, [x, 4.1, z + 31], [3.1, 8, 3.1], [-0.13, 0, 0]);
  ship.box(chalk, [x, 6.54, z + 30.7], [3.19, 1.16, 3.19], [-0.13, 0, 0]);
  ship.box(coal, [x, 8.1, z + 30.48], [3.2, 1.2, 3.2], [-0.13, 0, 0]);
  for (let j = 0; j < 6; j++)
    for (let k = 0; k < 4; k++)
      for (let h = 0; h < (j % 4 === 1 ? 3 : 2); h++) {
        const y = 1.5 + h * 2.6,
          cz = z - 30 + j * 8.46;
        const m = [red, iron, steel, yellow][(j * 3 + k + h) % 4];
        if (k === (side === 1 ? 0 : 3)) {
          const sx = x - side * 5.25;
          for (let rib = -9; rib <= 9; rib++)
            ship.box(m, [sx, y, cz + rib * 0.43], [0.17, 2.28, 0.159]);
          ship.box(iron, [sx, y + 1.18, cz], [0.17, 0.1, 8.31]);
          if ((j + h) % 3 === 0)
            ship.add(
              white,
              new T.PlaneGeometry(3.94, 0.96)
                .rotateY((-side * Math.PI) / 2)
                .translate(sx - side * 0.12, y, cz),
            );
        }
        ship.box(
          [red, iron, steel, yellow][(j * 3 + k + h) % 4],
          [x + (k - 1.5) * 2.63, y, cz],
          [2.55, 2.55, 8.31],
        );
      }
  for (let j = -5; j <= 5; j++)
    ship.box(warm, [x - side * 6.14, -0.26, z + j * 6.4], [0.19, 0.17, 0.51]);
}
export function harborWater(width = 750, depth = 1200) {
  const chop = grain(256, 0.29);
  chop.normalMap.repeat.set(32, 36);
  chop.roughnessMap.repeat.set(32, 36);
  const sea = new T.Mesh(
    new T.PlaneGeometry(width, depth),
    new T.MeshStandardMaterial({
      color: 0x1e3641,
      metalness: 0.04,
      roughness: 0.5,
      ...chop,
    }),
  );
  sea.rotation.x = -Math.PI / 2;
  return sea;
}
// The same builders support a one-off object or a material-batched street.
export function build(add: (panels: Panels) => void, shadows = true) {
  const panels = new Panels();
  add(panels);
  return panels.group(shadows);
}
