import * as T from '@tide3d/three';
import { asphalt, glow, neonBoard, seeded } from './materials';

const steel = 0x303945,
  ink = 0x12192a,
  trim = 0x7796ac,
  white = 0xe6fcff;
const rose = 0xff245b,
  sky = 0x20d9ff,
  orange = 0xff7628;
const box = new T.BoxGeometry(),
  rod = new T.CylinderGeometry(0.5, 0.5, 1, 12),
  plane = new T.PlaneGeometry(),
  bulb = new T.SphereGeometry(0.5, 12, 10);
const alloy = new T.MeshStandardMaterial({ metalness: 0.68, roughness: 0.36 });
const wall = new T.MeshStandardMaterial({ metalness: 0.32, roughness: 0.6 });
const lacquer = new T.MeshStandardMaterial({ metalness: 0.79, roughness: 0.21 });
const orbit = new T.MeshBasicMaterial({ toneMapped: false, fog: false });
const light = new T.MeshBasicMaterial({ toneMapped: false });
const haze = glow();

// Each architected layer owns a small set of shared materials and shapes.
function kit(parent: T.Object3D) {
  const buckets = new Map<T.Material, Map<T.BufferGeometry, { m: T.Matrix4; c: T.Color }[]>>();
  const node = new T.Object3D();
  function stamp(
    g: T.BufferGeometry,
    m: T.Material,
    c: number,
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    d: number,
    rx = 0,
    ry = 0,
    rz = 0,
  ) {
    let shapes = buckets.get(m);
    if (!shapes) {
      shapes = new Map();
      buckets.set(m, shapes);
    }
    let list = shapes.get(g);
    if (!list) {
      list = [];
      shapes.set(g, list);
    }
    node.position.set(x, y, z);
    node.scale.set(w, h, d);
    node.rotation.set(rx, ry, rz);
    node.updateMatrix();
    list.push({ m: node.matrix.clone(), c: new T.Color(c) });
  }
  function commit() {
    for (const [m, shapes] of buckets)
      for (const [g, rows] of shapes) {
        const mesh = new T.InstancedMesh(g, m, rows.length);
        mesh.castShadow = m === alloy || m === lacquer;
        mesh.receiveShadow = m !== light && m !== haze;
        rows.forEach((r, i) => {
          mesh.setMatrixAt(i, r.m);
          mesh.setColorAt(i, r.c);
        });
        parent.add(mesh);
      }
  }
  const block = stamp.bind(null, box),
    lit = stamp.bind(null, box, light);
  return {
    stamp,
    block,
    lit,
    commit,
    halo: (c: number, x: number, y: number, z: number, w: number, h: number) =>
      stamp(plane, haze, c, x, y, z, w, h, 1),
  };
}

export function buildStreet(scene: T.Scene) {
  const rnd = seeded(911),
    { stamp, block, lit, halo, commit } = kit(scene);
  const road = new T.Mesh(new T.PlaneGeometry(10, 96), asphalt());
  road.rotation.x = -Math.PI / 2;
  road.position.set(0, 0, -31);
  road.receiveShadow = true;
  scene.add(road);
  const marks = new T.MeshStandardMaterial({ roughness: 0.53, metalness: 0.15 });
  for (let s of [-1, 1]) {
    // Granite curb, steel rain gutter, lane reflectors, bollards.
    block(wall, 0x435070, s * 6.15, 0.045, -31, 2.3, 0.15, 96);
    block(alloy, ink, s * 4.93, 0.008, -31, 0.11, 0.025, 96);
    for (let j = -4; j < 40; j++) {
      const z = 7 - 2 * j;
      block(wall, trim, s * 5.09, 0.112, z, 0.21, 0.15, 1.94);
      block(alloy, steel, s * 6.2, 0.123, z, 1.95, 0.008, 0.04);
      block(marks, 0xe3e2cb, s * 4.29, 0.033, z, 0.077, 0.008, 1.97);
      block(marks, 0xecc174, s * 0.09, 0.033, z, 0.074, 0.009, 1.2);
      if (j % 3 === 0) {
        const x = 5.32 * s;
        stamp(rod, alloy, steel, x, 0.53, z, 0.18, 0.82, 0.18);
        stamp(rod, alloy, ink, x, 0.18, z, 0.32, 0.12, 0.32);
        lit(s > 0 ? sky : orange, x, 0.83, z, 0.18, 0.083, 0.18);
        lit(white, s * 4.14, 0.05, z, 0.15, 0.02, 0.08);
      }
    }
    // Shopfronts recede in bays. Different sash, shutter and lantern rhythms.
    for (let i = -1; i < 11; i++) {
      const z = 4 - i * 6.2,
        hue = [rose, sky, orange, 0xb458ff, 0x2bffc6][(i + 7 + (s > 0 ? 2 : 0)) % 5];
      const bright = s > 0 ? 0x7defff : 0xff8523;
      block(wall, i % 2 === 0 ? 0x373052 : 0x2d3754, 11 * s, 11, z, 7, 22, 6.18);
      block(lacquer, i % 3 === 0 ? 0x3d4763 : 0x182544, 7.44 * s, 1.48, z, 0.14, 2.86, 6);
      for (let j = 0; j < 9; j++) {
        const t = z - 2.7 + j * 0.675;
        if ((j + 2 * i) % 5 !== 0)
          lit(
            j % 3 === 0 ? 0x284161 : s < 0 ? 0xe38947 : 0x578d94,
            7.33 * s,
            1.78,
            t,
            0.08,
            1.9,
            0.59,
          );
        block(alloy, ink, 7.25 * s, 1.61, t + 0.31, 0.16, 3.1, 0.08);
      }
      // Bottles, grills, ticket machines and noren curtains.
      if (i >= 0 && i < 5) {
        for (let j = 0; j < 30; j++) {
          const t = z - 2.72 + j * 0.18,
            h = 0.16 + rnd() * 0.29;
          stamp(rod, alloy, j % 2 ? 0x894440 : 0x227177, 6.87 * s, 1 + h / 2, t, 0.118, h, 0.118);
          stamp(rod, alloy, steel, 6.87 * s, 1 + h, t, 0.068, 0.104, 0.068);
          stamp(rod, wall, 0xd8b091, 6.87 * s, 1 + h * 0.5, t, 0.119, h * 0.3, 0.119);
        }
        for (let j = 0; j < 9; j++) {
          const t = z - 2.57 + j * 0.64,
            h = 0.41 + rnd() * 0.2;
          block(wall, s < 0 ? 0xae242e : 0x2b6889, 6.71 * s, 2.5 - h / 2, t, 0.043, h, 0.615);
          lit(0xd7ae81, 6.67 * s, 2.52 - h, t, 0.032, 0.017, 0.605);
        }
        const v = s * 6.4,
          p = z - 2.45;
        block(alloy, steel, v, 1.06, p, 0.75, 1.86, 0.48);
        block(alloy, ink, v, 1.31, p + 0.249, 0.67, 1.14, 0.03);
        for (let j = 0; j < 5; j++) {
          lit(j === 0 ? bright : 0x627594, v, 1.76 - 0.205 * j, p + 0.267, 0.59, 0.164, 0.024);
          for (let k = 0; k < 5; k++)
            block(
              alloy,
              j % 2 === k % 2 ? orange : 0x629799,
              v - 0.21 + k * 0.104,
              1.73 - 0.205 * j,
              p + 0.282,
              0.071,
              0.101,
              0.02,
            );
        }
        block(alloy, ink, v, 0.49, p + 0.246, 0.38, 0.16, 0.042);
        for (let n = 0; n < 4; n++)
          block(alloy, ink, v - 0.26 + n * 0.046, 0.745, p + 0.28, 0.026, 0.088, 0.048);
        lit(0x1dffaa, v + 0.18, 0.72, p + 0.28, 0.124, 0.04, 0.038);
      }
      for (let k of [0.6, 1.03, 2.41, 2.55]) block(alloy, ink, 7.21 * s, k, z, 0.14, 0.056, 6.2);
      block(alloy, ink, 7.05 * s, 0.53, z, 0.39, 0.85, 5.95);
      block(alloy, trim, 7 * s, 0.98, z, 0.59, 0.08, 5.95);
      block(alloy, steel, s * 6.55, 3.03, z, 2.3, 0.21, 6.15, 0, 0, s * 0.15);
      block(alloy, ink, s * 5.5, 2.97, z, 0.17, 0.38, 6.19);
      lit(hue, s * 5.41, 2.91, z, 0.073, 0.107, 6);
      lit(white, s * 5.438, 3.05, z, 0.05, 0.033, 5.95);
      for (let k of [-2.53, 0, 2.53]) {
        if ((i + s) % 3 === 0) continue;
        const x = s * 6.18;
        stamp(rod, alloy, ink, x, 2.59, z + k, 0.033, 0.69, 0.033);
        stamp(bulb, light, bright, x, 2.29, z + k, 0.35, 0.52, 0.35);
        stamp(rod, alloy, ink, x, 2.04, z + k, 0.16, 0.075, 0.16);
        stamp(rod, alloy, ink, x, 2.53, z + k, 0.16, 0.075, 0.16);
        halo(bright, x, 2.29, z + k + 0.19, 1.41, 1.62);
      }
      for (let k = 0; k < 5; k++) {
        const y = 4.73 + 2.94 * k;
        block(alloy, ink, s * 7.39, y, z, 0.3, 1.85, 5.96);
        for (let j = 0; j < 8; j++) {
          if (rnd() > 0.65)
            lit(
              rnd() < 0.5 ? 0x49729e : 0xb78176,
              s * 7.21,
              y,
              z + 2.49 - j * 0.71,
              0.03,
              1.47,
              0.65,
            );
        }
        block(alloy, steel, s * 7.18, y - 0.96, z, 0.69, 0.15, 6.2);
        if (i < 5) {
          for (let j = 0; j < 3; j++)
            block(alloy, trim, 6.89 * s, y - 0.82 + j * 0.18, z, 0.045, 0.036, 6.2);
          for (let dz of [-2.65, 2.65])
            block(alloy, steel, 6.9 * s, y - 0.51, z + dz, 0.04, 0.86, 0.056);
          block(alloy, steel, 6.78 * s, y, z + 1, 0.63, 0.65, 1.12);
          for (let j = 0; j < 4; j++)
            block(alloy, ink, 6.45 * s, y - 0.18 + 0.12 * j, z + 1, 0.034, 0.061, 0.99);
        }
      }
      stamp(rod, alloy, trim, s * 6.85, 9.8, z + 2.93, 0.19, 19, 0.19);
      if (i % 2 === 0) lit(hue, s * 6.62, 10, z - 1.57, 0.066, 11, 0.05);
    }
  }
  // Wet markings float just above the optical layer.
  for (let z of [-7, -10, -35, -38]) {
    for (let i = -7; i <= 7; i++) {
      block(marks, 0xdbd8cd, 0.562 * i, 0.033, z, 0.34, 0.01, 1.45);
    }
  }
  // Suspended railway, overhead feeders and staggered steelwork.
  for (let z of [-18, -45]) {
    block(wall, 0x222f49, 0, 6.31, z, 15, 0.79, 3.65);
    block(alloy, ink, 0, 6.54, z, 15, 0.68, 4.03);
    lit(sky, 0, 6.63, z + 2.04, 14.32, 0.046, 0.053);
    for (let j = -6; j <= 6; j++) {
      block(alloy, trim, j, 7.38, z + 1.67, 0.038, 1.14, 0.07);
      block(alloy, steel, j, 6.11, z, 0.185, 0.8, 4.03);
      if (j % 4 === 0) lit(0xffa43f, j, 5.67, z, 1.2, 0.13, 0.24);
    }
    for (let j = 0; j < 4; j++) block(alloy, trim, 0, 7.24 + j * 0.23, z + 1.66, 15, 0.041, 0.045);
  }
  for (let i = 0; i < 11; i++) {
    const z = 3 - i * 3.7,
      base = 8 + rnd() * 3.5,
      sag = 0.45 + rnd() * 1.25,
      bias = rnd() * 1.9 - 1;
    for (let j = -8; j < 8; j++) {
      const t = (j + 0.5) / 8;
      block(
        alloy,
        ink,
        t * 7.3,
        base + t * t * sag + t * bias,
        z,
        0.954,
        0.033,
        0.04,
        0,
        0,
        Math.atan((2 * t * sag + bias) / 7.3),
      );
    }
  }
  const signs = ['雨巷', '夜市', '月光', '北口', '中心'];
  const displays = signs.map((word, i) =>
    neonBoard(word, [0xff1455, 0x00d6ff, 0xff7130, 0xb05aff, 0x00f6ce][i]),
  );
  function sign(s: number, z: number, y: number, w: number, index: number) {
    const x = s * (4.35 + w * 0.46),
      tone = [rose, sky, orange, 0xb05aff, 0x13ffe1][index];
    block(alloy, ink, x, y, z, w * 1.08, 2.1 * w, 0.28);
    stamp(plane, displays[index], 0xffffff, x, y, z + 0.154, w, w * 2, 1);
    for (let dir of [-1, 1]) {
      lit(tone, x + 0.49 * w * dir, y, z + 0.168, 0.043, w * 2, 0.053);
      lit(tone, x, y + dir * w, z + 0.168, w, 0.047, 0.06);
      block(alloy, trim, s * 6.73, y + dir * w * 0.72, z - 0.16, 2.99, 0.113, 0.17);
    }
    halo(tone, x, y, z + 0.19, w * 2.8, w * 3.5);
  }
  sign(-1, -2.25, 5.48, 2.03, 0);
  sign(1, -3.94, 5.8, 1.92, 1);
  sign(-1, -8.82, 5, 1.6, 2);
  sign(1, -10.5, 4.24, 1.4, 3);
  sign(-1, -14, 8.5, 2, 4);
  sign(1, -15.32, 8.9, 2.42, 0);
  for (let i = 0; i < 9; i++) sign(i % 2 === 0 ? -1 : 1, -21 - i * 4, 5 + (i % 3), 1.7, i % 5);
  // Backlit deep skyline and the Meridian wheel.
  for (let i = 0; i < 54; i++) {
    const x = (rnd() - 0.5) * 95,
      z = -76 - rnd() * 31,
      w = 3 + rnd() * 6,
      h = 10 + rnd() * 44;
    block(wall, ink, x, h / 2, z, w, h, w);
    stamp(rod, alloy, ink, x, h + 2, z, 0.12, 5, 0.12);
    lit(rose, x, h + 4.5, z, 0.3, 0.3, 0.3);
    for (let j = 0; j < h; j += 1.7) {
      if (rnd() < 0.36)
        lit(
          rnd() < 0.72 ? 0x89deff : orange,
          x,
          j,
          z + w * 0.5 + 0.04,
          w * (0.3 + rnd() * 0.67),
          0.31,
          0.12,
        );
    }
  }
  // Commuters waiting at the crossing. Umbrellas use shallow, faceted canopies.
  const dome = new T.SphereGeometry(0.5, 12, 6, 0, 2 * Math.PI, 0, Math.PI / 2);
  const trench = new T.CylinderGeometry(0.18, 0.234, 0.8, 10);
  for (let s of [-1, 1])
    for (let i = 0; i < 5; i++) {
      const x = s * (5.78 + 0.26 * (i % 2)),
        z = (s < 0 ? -0.6 : -2.87) - i * 4.8;
      const coat = [0x52265e, 0x212147, 0x721241, 0x264155, 0x624b1f][i];
      const fabric = i === 0 ? (s > 0 ? 0xefa134 : 0xff2148) : coat;
      stamp(bulb, alloy, ink, x, 1.68, z, 0.274, 0.364, 0.268);
      stamp(trench, wall, coat, x, 1.147, z, 1, 0.95, 0.714);
      stamp(bulb, wall, coat, x, 1.48, z, 0.424, 0.235, 0.321);
      stamp(bulb, wall, 0x382d39, x, 1.736, z, 0.304, 0.28, 0.291);
      stamp(rod, alloy, ink, x, 1.135, z, 0.415, 0.046, 0.311);
      stamp(rod, wall, trim, x, 1.553, z, 0.331, 0.094, 0.244);
      for (let a of [-1, 1]) {
        stamp(rod, wall, ink, x + a * 0.091, 0.585, z, 0.153, 0.851, 0.137);
        stamp(bulb, alloy, ink, x + a * 0.091, 0.205, z + 0.03, 0.153, 0.12, 0.284);
        stamp(rod, wall, coat, x + a * 0.21, 1.28, z, 0.121, 0.43, 0.162, 0.24, 0, 0.14 * a);
      }
      stamp(dome, alloy, fabric, x, 1.956, z, 1.292, 0.591, 1.292, 0.076, 0, 0.08 * s);
      stamp(rod, alloy, trim, x + 0.139, 1.768, z + 0.194, 0.023, 0.87, 0.023);
      stamp(rod, wall, coat, x + 0.18, 1.245, z + 0.155, 0.11, 0.249, 0.11, 2.01);
      stamp(rod, wall, coat, x - 0.23, 0.955, z + 0.033, 0.117, 0.249, 0.097);
      stamp(bulb, wall, ink, x + 0.144, 1.33, z + 0.193, 0.108, 0.12, 0.096);
      stamp(rod, alloy, ink, x, 2.245, z, 0.061, 0.088, 0.061);
    }
  // Pin-lit service towers are set behind the tramline.
  for (let s of [-1, 1])
    for (let i = 0; i < 6; i++) {
      const x = s * (9.45 + i * 0.27),
        z = -22 - i * 7,
        h = 26 + 3 * Math.cos(i);
      block(alloy, ink, x, 17, z, 2.3, h, 5);
      for (let k = 0; k < 11; k++) {
        const y = 8.8 + k * 1.94;
        block(alloy, trim, x - s * 0.47, y, z + 2.54, 0.95, 0.55, 0.27);
        for (let j = 0; j < 3; j++) {
          if (rnd() > 0.23)
            lit(
              rnd() < 0.42 ? 0xfbaa65 : 0x8ef7f8,
              x - s * (0.32 + j * 0.24),
              y,
              z + 2.68,
              0.172,
              0.37,
              0.035,
            );
        }
      }
      lit(s > 0 ? sky : rose, x - s * 1.18, 17, z + 2.49, 0.066, h, 0.08);
    }
  const ring = new T.TorusGeometry(1, 0.023, 8, 100);
  stamp(ring, orbit, 0xff784c, 0, 17, -32, 5, 5, 5);
  stamp(ring, orbit, 0xffda98, 0, 17, -32, 4.72, 4.72, 3);
  for (let j = 0; j < 72; j++) {
    const a = (j * Math.PI) / 36;
    block(
      orbit,
      orange,
      5.35 * Math.sin(a),
      17 + 5.35 * Math.cos(a),
      -32,
      0.075,
      j % 3 === 0 ? 0.39 : 0.16,
      0.19,
      0,
      0,
      -a,
    );
  }
  halo(0xfa6322, 0, 17, -31.88, 20, 20);
  commit();
}

function shuttle(body: number, forward: boolean) {
  const root = new T.Group(),
    { stamp, block, lit, halo, commit } = kit(root);
  // Negative Z is the nose. The lead taxi passes the nearest crosswalk.
  const glass = 0x12223c;
  block(alloy, ink, 0, 0.355, 0, 1.96, 0.295, 4.42);
  block(lacquer, body, 0, 0.65, 0, 2.03, 0.49, 4.25);
  block(lacquer, body, 0, 0.85, 0, 1.92, 0.22, 3.86);
  block(lacquer, glass, 0, 1.07, 0.13, 1.754, 0.5, 1.89);
  block(lacquer, glass, 0, 1.069, -0.977, 1.76, 0.105, 1.1, -0.53);
  block(lacquer, glass, 0, 1.064, 1.28, 1.76, 0.12, 1, 0.55);
  block(lacquer, body, 0, 1.344, 0.132, 1.78, 0.113, 1.715);
  block(alloy, ink, 0, 1.398, 0.25, 0.871, 0.042, 0.481);
  block(lacquer, body, 0, 1.453, 0.25, 0.75, 0.19, 0.42);
  for (let i = 0; i < 8; i++)
    block(alloy, ink, (i - 3.5) * 0.078, 1.463, 0.495, 0.034, 0.076, 0.017);
  block(alloy, ink, 0, 0.53, -2.163, 0.784, 0.103, 0.033);
  block(alloy, ink, 0, 0.419, -2.181, 1.316, 0.115, 0.049);
  for (let i = -6; i <= 6; i++) block(alloy, trim, 0.098 * i, 0.419, -2.209, 0.043, 0.108, 0.021);
  block(alloy, steel, 0, 0.29, -2.249, 2.109, 0.044, 0.167);
  block(alloy, ink, 0, 0.245, 2.144, 1.875, 0.112, 0.129);
  for (let i = 0; i < 7; i++) block(alloy, ink, 0.168 * (i - 3), 0.183, 2.151, 0.028, 0.155, 0.322);
  lit(0xffa320, 0, 1.467, 0.25, 0.728, 0.119, 0.46);
  for (let s of [-1, 1]) {
    block(alloy, steel, 0.884 * s, 1.12, 0.04, 0.063, 0.41, 0.1);
    block(lacquer, body, 0.877 * s, 1.087, -1, 0.052, 0.118, 1.12, -0.53);
    block(lacquer, body, 0.877 * s, 1.078, 1.28, 0.053, 0.118, 1.09, 0.55);
    block(lacquer, body, s * 1.071, 0.942, -0.883, 0.224, 0.112, 0.212);
    block(alloy, steel, s * 1.023, 0.34, 0, 0.06, 0.112, 2.36);
    lit(orange, 1.012 * s, 0.53, 0.18, 0.037, 0.029, 3.87);
    for (let z of [-1.39, 1.39]) {
      stamp(rod, wall, 0x050913, s * 0.882, 0.336, z, 0.695, 0.322, 0.695, 0, 0, Math.PI / 2);
      stamp(rod, alloy, trim, s * 1.051, 0.336, z, 0.513, 0.044, 0.513, 0, 0, Math.PI / 2);
      stamp(rod, alloy, ink, s * 1.081, 0.336, z, 0.37, 0.021, 0.37, 0, 0, Math.PI / 2);
    }
    block(alloy, ink, 0, 0.699, s * 2.128, 2.039, 0.225, 0.148);
    block(alloy, steel, 0, 0.377, s * 2.153, 2.009, 0.101, 0.163);
    for (let j = 0; j < 5; j++)
      block(alloy, ink, s * (0.216 + 0.107 * j), 0.513, 2.174, 0.057, 0.104, 0.07);
    lit(white, 0.721 * s, 0.712, -2.212, 0.54, 0.06, 0.054);
    for (let i = 0; i < 3; i++)
      lit(white, s * (0.54 + i * 0.101), 0.643, -2.222, 0.061, 0.096, 0.026);
    stamp(rod, alloy, steel, s * 0.779, 0.259, 2.218, 0.174, 0.252, 0.174, Math.PI / 2);
    stamp(rod, wall, ink, s * 0.779, 0.259, 2.24, 0.134, 0.262, 0.134, Math.PI / 2);
    block(alloy, ink, s * 0.519, 0.99, 1.867, 0.117, 0.151, 0.144);
    for (let i = 0; i < 4; i++)
      block(alloy, steel, s * 0.612, 0.916 + i * 0.029, 1.822 - i * 0.061, 0.269, 0.035, 0.11);
    lit(sky, 0.905 * s, 0.612, -2.215, 0.083, 0.261, 0.051);
    for (let j = 0; j < 4; j++)
      lit(0xff173b, (0.569 + 0.104 * j) * s, 0.705, 2.22, 0.076, 0.149, 0.052);
    const lensZ = forward ? -2.279 : 2.273;
    halo(forward ? sky : rose, s * 0.729, 0.716, lensZ, 2.55, 1.37);
    halo(forward ? white : rose, s * 0.729, 0.716, lensZ, 3.08, 0.28);
  }
  lit(0xff152d, 0, 0.749, 2.215, 2.029, 0.054, 0.04);
  block(alloy, steel, 0, 0.5, 2.22, 0.48, 0.157, 0.031);
  for (let i = 0; i < 6; i++) lit(0xfee9b3, (i - 2.5) * 0.06, 0.51, 2.24, 0.039, 0.052, 0.01);
  block(lacquer, ink, 0, 0.99, 1.938, 2.11, 0.071, 0.245);
  // Soft occlusion beneath the wheel wells, in addition to the live shadow.
  const shadow = new T.Mesh(
    new T.PlaneGeometry(2.035, 4.32),
    new T.MeshBasicMaterial({
      color: 0x03051c,
      transparent: true,
      depthWrite: false,
      opacity: 0.74,
    }),
  );
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.y = 0.059;
  root.add(shadow);
  commit();
  return root;
}

export function traffic(scene: T.Scene) {
  const cars: T.Group[] = [];
  for (let i = 0; i < 4; i++) {
    const forward = i % 2 === 0;
    const c = shuttle([0xf48d22, 0x2265ae, 0x9e1f4e, 0x0d777c][i], forward);
    c.rotation.y = forward ? Math.PI : 0;
    c.position.x = forward ? -2.16 : 2.24;
    if (i < 2) {
      const lamp = new T.PointLight(forward ? 0x55dfff : 0xff1842, forward ? 14 : 10, 8, 2);
      lamp.position.set(0, 0.651, forward ? -2.68 : 2.75);
      c.add(lamp);
    }
    scene.add(c);
    cars.push(c);
  }
  return (t: number) => {
    for (let i = 0; i < cars.length; i++) {
      const initial = (i % 2 === 0 ? -12 : 0) - 34.5 * (i >> 1);
      cars[i].position.z =
        19 - ((((19 - initial + (i % 2 === 0 ? -4.15 : 5.9) * t) % 69) + 69) % 69);
    }
  };
}

export function showers(scene: T.Scene) {
  const random = seeded(810);
  const rain = new T.MeshBasicMaterial({
    color: 0x8bc7f8,
    transparent: true,
    blending: T.AdditiveBlending,
    opacity: 0.205,
    depthWrite: false,
  });
  const count = 1950,
    drops = new T.InstancedMesh(plane, rain, count),
    node = new T.Object3D();
  for (let i = 0; i < count; i++) {
    node.position.set(random() * 18 - 9, random() * 12, random() * 48 - 50);
    node.rotation.z = -0.12;
    node.scale.set(0.006 + random() * 0.01, 0.07 + random() * 0.214, 1);
    node.updateMatrix();
    drops.setMatrixAt(i, node.matrix);
  }
  const b = drops.clone();
  scene.add(drops, b);
  const rings = new T.RingGeometry(0.89, 1, 16);
  const circles = new T.InstancedMesh(rings, rain, 100);
  const hits: { x: number; z: number; start: number; speed: number }[] = [];
  for (let i = 0; i < 100; i++) {
    const seed = {
      x: random() * 9 - 4.5,
      z: random() * 22 - 13,
      start: random(),
      speed: 2.1 + random() * 0.72,
    };
    hits.push(seed);
    node.position.set(seed.x, 0.046, seed.z);
    node.rotation.set(-Math.PI / 2, 0, 0);
    node.scale.setScalar(0.056 + random() * 0.112);
    node.updateMatrix();
    circles.setMatrixAt(i, node.matrix);
  }
  scene.add(circles);
  return (t: number, cameraZ: number) => {
    const drop = (t * 11.7) % 12;
    drops.position.set(drop * 0.12, -drop, cameraZ);
    b.position.set((drop - 12) * 0.12, 12 - drop, cameraZ);
    for (let i = 0; i < hits.length; i++) {
      const hit = hits[i];
      node.position.set(hit.x, 0.046, hit.z);
      node.scale.setScalar(0.013 + 0.141 * ((t * hit.speed + hit.start) % 1));
      node.updateMatrix();
      circles.setMatrixAt(i, node.matrix);
    }
    circles.instanceMatrix.needsUpdate = true;
  };
}
