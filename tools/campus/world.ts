import * as T from 'three';
import { lap, road, verge } from './course';

export const cube = new T.BoxGeometry();
export const leaf = new T.IcosahedronGeometry(1);
export const drum = new T.CylinderGeometry(1, 1, 1, 16);
export const cone = new T.CylinderGeometry(0.05, 1, 1, 8);
export const lit = new T.MeshLambertMaterial();
export const flat = new T.MeshBasicMaterial();
const pose = new T.Object3D(),
  tint = new T.Color();
type Placement = [
  color: number,
  x: number,
  y: number,
  z: number,
  w: number,
  h: number,
  d: number,
  a: number,
  rx: number,
  rz: number,
];
export function put(
  mesh: T.InstancedMesh,
  i: number,
  color: number,
  x: number,
  y: number,
  z: number,
  w: number,
  h: number,
  d: number,
  a = 0,
  rx = 0,
  rz = 0,
) {
  pose.position.set(x, y, z);
  pose.rotation.set(rx, a, rz, 'YXZ');
  pose.scale.set(w, h, d);
  pose.updateMatrix();
  mesh.setMatrixAt(i, pose.matrix);
  mesh.setColorAt(i, tint.setHex(color));
}
export const population = { trees: 10581, lamps: 764, people: 186, traffic: 46, parked: 216 };
export const paint = [0xf6c14f, 0x69bcdc, 0xef785e, 0x517192, 0xfdf8dc, 0x60b9a1];
export function campus(scene: T.Scene, wet: boolean) {
  let seed = 277;
  function random() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  }
  const cream = 0xfff6da,
    ink = 0x244159,
    copper = 0x2ca398,
    glass = wet ? 0xffc26b : 0x4682a0;
  const groups = new Map<
    string,
    {
      cx: number;
      cz: number;
      range: number;
      group: T.Group;
      bins: Map<T.BufferGeometry, Placement[]>;
    }
  >();
  // One instance buffer per cell, geometry and visibility tier. Build once.
  function batch(shape: T.BufferGeometry, range: number, emissive = false) {
    return (
      color: number,
      x: number,
      y: number,
      z: number,
      w: number,
      h: number,
      d: number,
      a = 0,
      rx = 0,
      rz = 0,
    ) => {
      const size = range > 200 ? 320 : 160;
      const cx = range ? (Math.floor(x / size) + 0.5) * size : 0,
        cz = range ? (Math.floor(z / size) + 0.5) * size : 0;
      const key = [cx, cz, range, emissive].join('/');
      let cell = groups.get(key);
      if (!cell) {
        cell = { cx, cz, range, group: new T.Group(), bins: new Map() };
        groups.set(key, cell);
        cell.group.userData.emissive = emissive;
        cell.group.matrixAutoUpdate = false;
      }
      let rows = cell.bins.get(shape);
      if (!rows) {
        rows = [];
        cell.bins.set(shape, rows);
      }
      rows.push([color, x, y, z, w, h, d, a, rx, rz]);
    };
  }
  const box = batch(cube, 480),
    detail = batch(cube, 145),
    glow = batch(cube, 160, true);
  const base = batch(cube, 0),
    rock = batch(leaf, 0),
    crown = batch(leaf, 380),
    disc = batch(drum, 350),
    roof = batch(cone, 350);
  base(0x89c77d, 270, -1.1, 0, 2100, 2, 1400);
  base(0x32b6ca, -404, -0.03, 0, 756, 0.1, 1400);
  for (let i = 0; i < 360; i++)
    base(0x9deae6, -27 - random() * 115, 0.04, random() * 800 - 400, 1 + random() * 5, 0.035, 0.22);
  for (let i = 0; i < 46; i++) {
    const a = i * 2.4,
      r = 535 + random() * 255;
    rock(
      i % 2 ? 0x57969a : 0x799baf,
      120 + Math.sin(a) * r,
      -18,
      Math.cos(a) * r,
      140,
      60 + random() * 150,
      135,
      a,
    );
  }
  for (let i = 0; i < 28; i++) {
    const x = random() * 840 - 380,
      z = random() * 940 - 470,
      h = 70 + random() * 40;
    for (let j = 0; j < 4; j++) rock(0xfffdf0, x + j * 14, h, z, 23, 6 + random() * 10, 12);
  }
  for (let i = -6; i < 7; i++) {
    const z = i * 52,
      x = -43 - random() * 40;
    box(0xcb8051, -34, 0.41, z, 18, 0.6, 3);
    box(cream, x, 0.83, z, 3, 1.4, 9);
    box(ink, x, 6, z, 0.2, 12, 0.2);
    roof(i % 2 ? 0xff9560 : cream, x, 6, z, 1, 11, 4);
  }
  // Promenade, bicycle lanes, tram stops and crossings.
  const n = 256,
    step = lap / n;
  for (let i = 0; i < n; i++) {
    for (const [side, y, width, color] of [
      [0, 0, 16, 0x485567],
      [-10, 0.13, 4, 0xefcdac],
      [10, 0.13, 4, 0xefcdac],
      [-7.3, 0.04, 1.3, 0x49b9a6],
      [7.3, 0.04, 1.3, 0x49b9a6],
    ]) {
      const { x, z, a } = road(step * i, side);
      box(color, x, y, z, width, 0.26, step * (1 - side / 120) + 0.76, a);
    }
    for (const k of [-6.55, -2, 2, 6.55]) {
      const { x, z, a } = road(step * i, k);
      box(cream, x, 0.15, z, 0.15, 0.02, Math.abs(k) > 3 ? step + 0.5 : 2.7, a);
    }
    if (i % 16 === 5)
      for (let j = -6; j <= 6; j++) {
        const { x, z, a } = road(step * i, j);
        detail(cream, x, 0.172, z, 0.53, 0.025, 3, a);
      }
  }
  let buildings = 0;
  const glassPane = wet ? glow : detail;
  function hall(x: number, z: number, w: number, d: number, floors: number) {
    buildings++;
    const h = floors * 3.8,
      c = [0xf8d494, 0xd77c60, 0xeaa082, 0xffebc5][buildings % 4];
    box(c, x, h / 2, z, w, h, d);
    box(cream, x, h + 0.35, z, w + 1, 0.7, d + 1);
    box(copper, x, h + 1, z, w - 0.8, 0.8, d - 0.8);
    for (const sign of [-1, 1]) {
      for (let i = 0; i < floors; i++) {
        const y = 2 + i * 3.8;
        box(ink, x, y, z + sign * (d / 2 + 0.06), w - 1.5, 2.25, 0.18);
        box(ink, x + sign * (w / 2 + 0.06), y, z, 0.18, 2.25, d - 1.5);
        for (let j = 2; j < w - 1; j += 3)
          glassPane(glass, x - w / 2 + j, y, z + sign * (d / 2 + 0.22), 2.41, 1.94, 0.22);
        for (let j = 2; j < d - 1; j += 3)
          glassPane(glass, x + sign * (w / 2 + 0.22), y, z - d / 2 + j, 0.22, 1.94, 2.41);
      }
      for (let j = 1; j < d; j += 6)
        detail(cream, x + sign * (w / 2 + 0.44), h / 2, z - d / 2 + j, 0.56, h, 0.47);
      box(cream, x + (sign * w) / 2, 3.72, z, 4, 0.34, d);
    }
  }
  for (let i = -4; i <= 4; i++) hall(35, i * 41 + 5, 28, 31, 3 + ((i + 5) % 3));
  for (let i = -2; i < 10; i++)
    for (let j = -7; j <= 7; j++) {
      const x = 120 + i * 57,
        z = j * 56;
      if ((x < 90 && Math.abs(z) < 227) || Math.abs(verge(x, z)) < 42 || (i + j) % 6 === 0)
        continue;
      hall(x, z, 38, 32, 2 + Math.floor(random() * 5));
    }
  // A copper observatory with four clock faces.
  const tx = 15,
    tz = -27;
  box(0xe98051, tx, 13, tz, 7, 26, 7);
  for (const y of [1, 17, 18, 25, 26]) box(cream, tx, y, tz, 8.1, 0.55, 8.1);
  for (const dx of [-1, 1])
    for (const dz of [-1, 1]) box(cream, tx + dx * 3.48, 12.5, tz + dz * 3.48, 0.56, 25, 0.56);
  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 2;
    const cx = (r: number) => tx + Math.sin(a) * r,
      cz = (r: number) => tz + Math.cos(a) * r;
    disc(ink, cx(3.58), 21.55, cz(3.58), 2.52, 0.28, 2.52, a, Math.PI / 2);
    disc(cream, cx(3.78), 21.55, cz(3.78), 2.22, 0.18, 2.22, a, Math.PI / 2);
    box(ink, cx(3.98), 22.23, cz(3.98), 0.21, 1.5, 0.18, a);
    box(
      ink,
      cx(3.98) + 0.53 * Math.cos(a),
      21.25,
      cz(3.98) - 0.53 * Math.sin(a),
      1.4,
      0.22,
      0.2,
      a,
      0,
      -0.47,
    );
  }
  roof(copper, tx, 29, tz, 6.3, 7, 6.3, Math.PI / 8);
  disc(0xffcc63, tx, 33, tz, 0.16, 4, 0.16);
  box(0xff5646, tx + 1.25, 34, tz, 2.5, 1.25, 0.15);
  function plot(min: number): [number, number] {
    for (;;) {
      const x = random() * 669 - 25,
        z = random() * 990 - 495;
      if (
        Math.abs(verge(x, z)) > min &&
        Math.hypot(x - tx, z - tz) > 10 &&
        !(x > 18 && x < 89 && Math.abs(z) < 205) &&
        (Math.abs(x - 120 - Math.round((x - 120) / 57) * 57) > 22 ||
          Math.abs(z - Math.round(z / 56) * 56) > 19)
      )
        return [x, z];
    }
  }
  for (let i = 0; i < population.trees; i++) {
    let [x, z] = plot(18);
    if (i < 220) ({ x, z } = road((i * lap) / 220, i % 2 ? 14 : -14));
    if (Math.hypot(x - tx, z - tz) < 9) x = -18;
    const s = 0.66 + random() * 0.63,
      c = [0x2a9c79, 0x69bd63, 0xa3cd59, 0xfe9b94, 0x349a63][i % 5];
    box(0x82543d, x, 2 * s, z, 0.46 * s, 4 * s, 0.46 * s);
    crown(c, x, 5.25 * s, z, 2.9 * s, 3.3 * s, 2.65 * s, i);
    crown(c, x + 1.46 * s, 4.33 * s, z + 0.57 * s, 1.93 * s, 2.1 * s, 1.96 * s, i);
  }
  for (let i = 0; i < population.lamps; i++) {
    let [x, z] = plot(18),
      a = 0;
    if (i < 144) ({ x, z, a } = road((i * lap) / 144, i % 2 ? 8.6 : -8.6));
    detail(ink, x, 2.8, z, 0.15, 5.6, 0.15);
    glow(0xffecab, x, 5.6, z, 0.5, 0.85, 0.5);
    detail(ink, x, 6.1, z, 0.7, 0.18, 0.7);
    if (i < 144) {
      detail(
        i % 4 < 2 ? 0xff6955 : 0xffbe37,
        x + 0.74 * Math.cos(a),
        4.1,
        z - 0.74 * Math.sin(a),
        1.2,
        2,
        0.12,
        a,
      );
      glow(
        cream,
        x + 0.74 * Math.cos(a),
        4.1,
        z - 0.74 * Math.sin(a),
        0.53,
        0.53,
        0.15,
        a,
        0,
        0.785,
      );
    }
  }
  box(0x73818b, 72, 0.02, 0, 30, 0.22, 198);
  for (let i = 0; i < population.parked; i++) {
    const x = 60 + (i % 9) * 3,
      z = 6 + Math.floor(i / 9) * 8 - 96;
    box(paint[i % 6], x, 0.78, z, 2, 1, 4);
    detail(ink, x, 1.36, z, 1.77, 0.7, 2.61);
  }
  const cells = Array.from(groups.values());
  let instances = 0;
  for (const { group, bins, range } of cells) {
    scene.add(group);
    for (const [geometry, rows] of bins) {
      const mesh = new T.InstancedMesh(geometry, group.userData.emissive ? flat : lit, rows.length);
      mesh.castShadow = mesh.receiveShadow = !group.userData.emissive && range !== 0;
      instances += rows.length;
      mesh.matrixAutoUpdate = false;
      rows.forEach((row, i) => put(mesh, i, ...row));
      group.add(mesh);
    }
    bins.clear();
  }
  return {
    buildings,
    instances,
    update(x: number, z: number, wide: boolean) {
      for (const cell of cells) {
        const cutoff = cell.range * (wide ? 1.6 : 1) + (cell.range > 200 ? 227 : 114);
        cell.group.visible = !cell.range || (x - cell.cx) ** 2 + (z - cell.cz) ** 2 < cutoff ** 2;
      }
    },
  };
}
