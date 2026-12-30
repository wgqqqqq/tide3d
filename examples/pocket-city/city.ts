import * as T from '@tide3d/three';
import { District } from '@tide3d/engine/kits';

const tau = Math.PI * 2;
const ink = 0x203a59,
  milk = 0xfff6dd,
  lemon = 0xffbc38,
  red = 0xed493d;
const gold = 0xffdc74,
  mint = 0x75fff2,
  reef = 0x54d2da;

// A fixed gradient on the local faces gives the tiny buildings clear silhouettes
// even when a device cannot allocate a shadow map. The unlit palette is sRGB.
function shade(g: T.BufferGeometry) {
  const n = g.attributes.normal,
    p = g.attributes.position;
  const color = new Float32Array(n.count * 3);
  for (let i = 0; i < n.count; i++) {
    const direct = Math.max(0, -0.39 * n.getX(i) + 0.82 * n.getY(i) + 0.5 * n.getZ(i));
    const ambient = 0.31 + 0.13 * p.getY(i);
    color.set(
      [ambient + 0.8 * direct, ambient + 0.09 + 0.7 * direct, ambient + 0.24 + 0.52 * direct],
      i * 3,
    );
  }
  g.setAttribute('color', new T.BufferAttribute(color, 3));
  return g;
}
const cube = shade(new T.BoxGeometry());
const tube = shade(new T.CylinderGeometry(0.5, 0.5, 1, 12));
const hat = shade(new T.CylinderGeometry(0.03, 0.5, 1, 8));
const crown = shade(new T.IcosahedronGeometry(0.5, 0));
const stone = shade(new T.DodecahedronGeometry(0.5, 0));
const gable = shade(new T.CylinderGeometry(0.71, 0.71, 1, 3).rotateX(-Math.PI / 2));
const plane = new T.PlaneGeometry();
const spot = new T.CircleGeometry(0.5, 12).rotateX(-Math.PI / 2);
const nightShade = (c: number) => {
  const r = Math.floor((c >> 16) * 0.19 + 4),
    g = Math.floor(((c >> 8) & 255) * 0.27 + 10),
    b = Math.floor((c & 255) * 0.44 + 25);
  return (r << 16) + (g << 8) + b;
};

export function buildCity(scene: T.Scene, seed: number) {
  const world = new District(seed);
  const random = () => world.random();
  const pick = (a: number[]) => a[Math.floor(random() * a.length)];
  const m = new T.Matrix4(),
    rotation = new T.Euler(),
    scale = new T.Vector3();
  function part(
    g: T.BufferGeometry,
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    d: number,
    c: number,
    n = nightShade(c),
    yaw = 0,
    roll = 0,
    pitch = 0,
  ) {
    m.makeRotationFromEuler(rotation.set(pitch, yaw, roll, 'YXZ'))
      .scale(scale.set(w, h, d))
      .setPosition(x, y, z);
    world.stamp(g, m, c, n);
  }
  const box = part.bind(null, cube);
  const post = part.bind(null, tube);
  const disc = part.bind(null, spot);
  const rect = (
    x: number,
    y: number,
    z: number,
    w: number,
    d: number,
    c: number,
    n = nightShade(c),
    yaw = 0,
  ) => part(plane, x, y, z, w, d, 1, c, n, yaw, 0, -Math.PI / 2);
  // Project building silhouettes onto the terrain once. This also darkens
  // the road below them without adding a shadow pass or sampling a texture.
  const shades: number[] = [],
    halos: number[] = [];
  function shadow(x: number, z: number, w: number, d: number, h: number) {
    const a = x - w * 0.5,
      b = x + w * 0.5,
      c = z - d * 0.5,
      f = z + d * 0.5;
    const u = h * 0.43,
      v = h * 0.29;
    const wall = [
      [a, f],
      [b, f],
      [b + u, f - v],
      [b + u, c - v],
      [a + u, c - v],
      [a, c],
    ];
    for (let i = 2; i < wall.length; i++)
      for (const [x, z] of [wall[0], wall[i - 1], wall[i]]) shades.push(x, 0.269, z);
  }
  function glow(x: number, y: number, z: number, r: number) {
    for (let i = 0; i < 12; i++) {
      halos.push(x, y, z);
      for (const k of [i + 1, i]) {
        const a = (k * tau) / 12;
        halos.push(x + r * Math.cos(a), y, z + r * Math.sin(a));
      }
    }
  }
  function layer(points: number[], color: number, opacity: number, additive = false) {
    const g = new T.BufferGeometry();
    g.setAttribute('position', new T.Float32BufferAttribute(points, 3));
    if (additive) {
      const colors = new Float32Array(points.length);
      for (let i = 0; i < points.length; i += 9) colors.set([1, 1, 1], i);
      g.setAttribute('color', new T.BufferAttribute(colors, 3));
    }
    const mesh = new T.Mesh(
      g,
      new T.MeshBasicMaterial({
        color,
        opacity,
        transparent: true,
        depthWrite: false,
        vertexColors: additive,
        blending: additive ? T.AdditiveBlending : T.NormalBlending,
      }),
    );
    scene.add(mesh);
    return mesh;
  }
  function tree(x: number, z: number, size = 1, base = 0.21) {
    const color = pick([0x428f49, 0x93c745, 0x43b98b, 0x64b954, 0xbbd958]);
    disc(
      x + 0.44 * size,
      base + 0.036,
      z - 0.23 * size,
      2.9 * size,
      1,
      2.25 * size,
      0x569253,
      0x132f42,
    );
    box(x, base + 0.74 * size, z, 0.34 * size, 1.5 * size, 0.34 * size, 0x815149);
    part(crown, x, base + 2.02 * size, z, 2.55 * size, 2.57 * size, 2.55 * size, color);
    if (random() < 0.57)
      part(
        crown,
        x - 0.39 * size,
        base + 2.96 * size,
        z + 0.18 * size,
        1.82 * size,
        2 * size,
        1.82 * size,
        color,
      );
  }

  // Ocean, tidal shelves, surf and silhouettes of the breakwaters.
  const ocean = new T.CircleGeometry(232, 40).rotateX(-Math.PI / 2);
  const seaColors = new Float32Array(ocean.attributes.position.count * 3);
  for (let i = 0; i < ocean.attributes.position.count; i++)
    seaColors.set(i === 0 ? [1, 1, 1] : [0.13, 0.26, 0.72], i * 3);
  ocean.setAttribute('color', new T.BufferAttribute(seaColors, 3));
  part(ocean, 0, -2.15, 0, 1, 1, 1, 0x46d6d7, 0x20467a);
  rect(0, -2.21, 0, 1400, 1400, 0x196db8, 0x0c2469);
  const land = (x: number, z: number, w: number, d: number) => {
    rect(x, -2.11, z, w + 18, d + 18, 0x38bfc9, 0x173e64);
    rect(x, -2.07, z, w + 10, d + 10, 0x58d5d4, 0x14506b);
    rect(x, -2.03, z, w + 3, d + 3, 0xa0e7db, 0x216181);
    box(x, -1.23, z, w, 2.35, d, 0x66758f);
    box(x, -0.23, z, w + 0.3, 0.25, d + 0.3, 0xfde5ac);
  };
  land(0, -31.4, 172, 109.2);
  land(0, 61.4, 172, 49.2);
  rect(0, -2.01, 30, 183, 9, 0x31bbcd, 0x173655);
  for (let i = 0; i < 560; i++) {
    const x = random() * 325 - 162,
      z = random() * 290 - 145;
    if (Math.min(Math.abs(x), Math.abs(z)) < 90 && Math.max(Math.abs(x), Math.abs(z)) < 87)
      continue;
    const tint = random() < 0.46;
    rect(
      x,
      -1.94,
      z,
      0.7 + random() * 4,
      0.12 + random() * 0.26,
      tint ? 0xa0f0ee : 0x6ecdda,
      tint ? 0x236282 : 0x1b456e,
      -0.48,
    );
  }

  // The same pitch and offset as the road graph. Asphalt is at y=0.
  const asphalt = 0x3f5065,
    roadNight = 0x13213e;
  for (let i = 0; i <= 8; i++) {
    const t = (i - 4) * 20;
    rect(t, 0, 0, 6.4, 166.4, asphalt, roadNight);
    rect(0, 0.004, t, 166.4, 6.4, asphalt, roadNight);
    for (let j = 0; j < 8; j++) {
      const u = (j - 3.5) * 20;
      for (const dir of [-1, 1]) {
        rect(t + dir * 2.94, 0.019, u, 0.09, 12, 0xe6e2c9, 0x6a8596);
        rect(u, 0.019, t + dir * 2.94, 12, 0.09, 0xe6e2c9, 0x6a8596);
      }
      for (const k of [-3, 0, 3]) {
        rect(t, 0.015, u + k, 0.18, 1.6, gold, 0xc49054);
        rect(u + k, 0.016, t, 1.6, 0.18, gold, 0xc49054);
      }
      for (let k = -3; k <= 3; k++) {
        rect(t + k * 0.74, 0.023, u - 5.6, 0.42, 1.23, milk, 0x84a6bd);
        rect(u + 5.6, 0.023, t + k * 0.74, 1.23, 0.42, milk, 0x84a6bd);
      }
    }

    // Short box bridges. Two of the crossings have vermilion cable stays.
    const cable = i === 2 || i === 6;
    box(t, -0.46, 30, 7.7, 0.87, 15, 0x60879e);
    for (const side of [-1, 1]) {
      const tx = t + side * 3.5;
      box(tx, 0.3, 30, 0.35, 0.66, 14, cable ? red : milk, cable ? 0xf47064 : 0x6688aa);
      if (cable) {
        for (const v of [-1, 1]) {
          box(tx, 2.85, 30 + v * 4, 0.65, 8, 0.68, red);
          box(tx, 6.92, 30 + v * 4, 0.65, 0.35, 0.68, milk, gold);
          for (const s of [-1, 1])
            box(tx, 3.3, 30 + v * 4 + s * 1.85, 0.17, 6.78, 0.17, milk, 0xf5945a, 0, 0, -s * 0.6);
        }
        box(t, 5.81, 30 + side * 4, 7.6, 0.54, 0.64, red);
      }
    }
  }

  function shop(x: number, z: number, w: number, d: number, h: number) {
    const color = pick([0xffe8af, 0xf29e79, 0xfff3cf, 0x95d2cf, 0x93bcdf, 0xffdc74]);
    shadow(x, z, w, d, h + 1);
    const tile = pick([0xf2704b, 0xdb414c, 0xffa24f, 0x3e8197]);
    box(x + 0.48, 0.34, z - 0.42, w + 0.6, 0.29, d + 0.57, 0x728172);
    box(x, 0.35 + h / 2, z, w, h, d, color);
    for (let k = 1.85; k < h; k += 2.3) {
      const n = pick([0x182745, gold, 0xffba69, 0x203953]);
      const windows = Math.max(2, Math.floor(w / 1.9));
      for (let j = 0; j < windows; j++)
        part(
          plane,
          x + ((j + 0.5) / windows - 0.5) * w,
          k,
          z + d / 2 + 0.045,
          1.01,
          1.11,
          1,
          0x315576,
          n,
        );
      part(plane, x + w / 2 + 0.045, k, z, 0.72 * d, 0.83, 1, 0x29405d, n, Math.PI / 2);
    }
    box(x, h + 0.4, z, w + 0.39, 0.33, d + 0.48, milk);
    if (random() < 0.54) {
      part(gable, x, h + 0.94, z, w * 0.88, 1.42, d + 0.43, tile);
      box(x - 0.31 * w, h + 1.5, z - 0.2 * d, 0.8, 1.91, 0.89, 0xe0bfa4);
    } else {
      box(x, h + 0.63, z, w * 0.93, 0.23, d * 0.92, tile);
      box(x + 0.24 * w, h + 1, z - 0.18 * d, 1.7, 0.85, 1.33, milk);
    }
    for (let stripe = 0; stripe < 5; stripe++)
      box(
        x + (stripe - 2) * w * 0.152,
        2.5,
        z + d / 2 + 0.31,
        w * 0.152,
        0.15,
        0.79,
        stripe % 2 === 0 ? tile : milk,
        undefined,
        0,
        0,
        0.19,
      );
  }

  function tower(x: number, z: number, h: number) {
    const color = pick([0xe1e3e3, 0xf7eecc, 0xe4dfcc, 0xffdda2]);
    const pane = pick([0x2d668a, 0x3e8499, 0x24788a, 0x468ab2]);
    const w = 6.4 + random() * 2,
      d = 7.2 + random() * 1.8;
    const offset = random() < 0.55;
    shadow(x, z, w, d, h);
    box(x, 0.29, z, 10.6, 0.42, 10.6, 0x9ea3ac);
    box(x, h / 2, z, w, h, d, color);
    for (let k = 1.5; k < h - 0.75; k += 2.15) {
      const n = pick([0x1d5073, 0xffb14d, gold, 0x273965, 0x2c6f8d]);
      box(x, k, z, w + 0.05, 1.53, d + 0.05, pane, n);
      if (random() < 0.6)
        part(
          plane,
          x + 1.23,
          k,
          z + d / 2 + 0.06,
          0.48 * w,
          1.41,
          1,
          0x60adbb,
          pick([gold, 0xf38e4d, 0x28577d]),
        );
    }
    for (const j of [-1, 1])
      for (const s of [-1, 1]) box(x + (j * w) / 2, h / 2, z + (s * d) / 2, 0.5, h, 0.51, color);
    if (offset) box(x - w * 0.5, h * 0.6, z - 0.6, 2, h * 1.16, 3, color);
    if ((x + z) % 40 === 0) {
      for (const j of [-1, 0, 1]) {
        box(x + j * w * 0.25, h / 2, z + d / 2, 0.21, h, 0.21, color);
        box(x + w / 2, h / 2, z + j * d * 0.25, 0.21, h, 0.21, color);
      }
    } else {
      box(x + 2.12, h / 2, z + d / 2, 0.88, h, 0.34, color);
      box(x + w / 2, h / 2, z - 2.14, 0.44, h, 0.87, color);
    }
    if (h > 20 && x < 0) {
      box(x, h + 2.16, z, w * 0.74, 4.02, d * 0.72, color);
      box(x, h + 3.05, z, w * 0.75, 1.09, d * 0.73, pane, mint);
      box(x, h + 4.37, z, w * 0.58, 0.65, d * 0.56, color);
    }
    box(x, h + 0.1, z, w + 0.7, 0.42, d + 0.7, color);
    box(x, h + 0.35, z, w - 0.44, 0.23, d - 0.33, 0x818ea4);
    box(x - 1, h + 1.2, z - 1, 3.6, 1.94, 3.54, 0xc6d9df);
    for (let v = 0; v < 3; v++) box(x + 2, h + 0.73, z + 2 - v * 1.27, 1.67, 0.64, 1.02, milk);
    if (h > 20) {
      post(x - 1, h + 4, z - 1, 0.35, 6, 0.35, ink);
      post(x - 1, h + 7, z - 1, 0.56, 0.64, 0.56, red, 0xff5261);
    }
  }

  function park(x: number, z: number, sports: boolean) {
    if (sports) {
      rect(x, 0.245, z, 8.7, 10.6, milk, 0x7cd7cf);
      rect(x, 0.259, z, 8.31, 10.21, 0x28ab77);
      for (let k = 0; k < 5; k++) rect(x, 0.269, z - 4 + k * 2, 8.25, 1, 0x44be79);
      rect(x, 0.276, z, 8.42, 0.21, milk, 0x409da6);
      disc(x, 0.292, z, 3.12, 1, 3.12, milk);
      disc(x, 0.302, z, 2.76, 1, 2.76, 0x28ab77);
      for (const j of [-1, 1]) {
        for (const t of [-1, 1]) box(x + t * 1.6, 0.86, z + j * 5.17, 0.23, 1.27, 0.22, milk);
        box(x, 1.5, z + j * 5.17, 3.47, 0.22, 0.23, milk);
      }
    } else {
      for (let k = 0; k < 2; k++)
        rect(x, 0.25, z, 1.52, 14.3, 0xffd796, undefined, (Math.PI * (k + 0.5)) / 2);
      post(x, 0.39, z, 6, 0.48, 6, 0xffebc5);
      post(x, 0.59, z, 5.2, 0.33, 5.2, reef, 0x179dbe);
      post(x, 1.3, z, 1.23, 1.2, 1.23, milk);
      post(x, 1.95, z, 2.6, 0.32, 2.6, milk, gold);
      part(crown, x, 2.78, z, 1.3, 1.47, 1.3, 0x7fe9f5, mint);
    }
    for (let i = 0; i < 4; i++)
      for (const side of [-1, 1]) tree(x + side * 5.04, z - 4.8 + i * 3.2, 0.68 + random() * 0.42);
  }
  function needle(x: number, z: number) {
    post(x, 0.7, z, 9.51, 1.23, 9.51, milk);
    post(x, 1.32, z, 8.6, 0.3, 8.6, red, 0xf1544f);
    for (let i = 0; i < 4; i++) {
      const a = (i * tau) / 4;
      box(x + Math.cos(a) * 1.8, 11, z - Math.sin(a) * 1.8, 0.81, 20.6, 1.1, milk, gold, a, 0.12);
    }
    post(x, 10, z, 1.98, 19, 1.98, red);
    post(x, 20.91, z, 5.86, 1.52, 5.86, red, 0xff6750);
    post(x, 21.9, z, 9.6, 0.75, 9.6, milk);
    post(x, 23.45, z, 8.76, 2.48, 8.76, 0x335d82, 0x34bedd);
    post(x, 24.9, z, 9.7, 0.58, 9.7, red, 0xff744d);
    part(hat, x, 26.32, z, 9, 2.56, 9, milk);
    post(x, 29.15, z, 1.13, 5.22, 1.13, milk);
    post(x, 31.26, z, 0.67, 3.63, 0.67, red, 0xff5c3a);
    part(crown, x, 33.29, z, 0.92, 0.92, 0.92, red, gold);
  }

  world.blocks({ columns: 8, rows: 8, size: 20, street: 6.4 }, (x, z, span, i, j) => {
    if (z === 30) return;
    box(x, 0.021, z, span, 0.26, span, 0xe7d9c7);
    const lawn = pick([0x8fcf75, 0xa6d770, 0x8fcb5b, 0xbcd976]);
    box(x, 0.133, z, span - 1.54, 0.16, span - 1.54, lawn, 0x153b4a);
    const civic = i === 2 && j === 3;
    if (civic) {
      needle(x, z);
      shadow(x, z, 4, 4, 18);
    } else if ((i + j * 3) % 7 === 0 || (i === 4 && j === 4)) park(x, z, (i + j) % 3 === 0);
    else if ((j < 3 && i < 6) || (i < 2 && j < 5)) {
      const bias = Math.max(0, 29 - 6.2 * Math.hypot(i - 2.5, j - 1.5));
      tower(x, z, 8 + bias * (0.59 + random() * 0.87));
    } else if (j === 4 && i === 7) {
      tower(x, z, 16);
    } else if (random() < 0.53) {
      shop(x - 2.93, z, 4.74, 7.55, 5.69 + Math.floor(random() * 3) * 2.3);
      shop(x + 2.63, z - 0.69, 5.12, 6.21, 3.43 + Math.floor(random() * 2) * 2.3);
    } else {
      shop(x, z - 0.82, 8.77, 6.49, 5.72 + Math.floor(random() * 3) * 2.35);
    }
    if ((i + j * 3) % 7 !== 0)
      for (const s of [-1, 1]) {
        tree(x + s * 4.46, z + 4.83, 0.8 + random() * 0.44);
        if (random() < 0.52) tree(x + s * 4.76, z - 4.72, 0.8 + random() * 0.44);
      }
    for (const s of [-1, 1]) {
      box(x + 6.14 * s, 1.84, z - 6.21 * s, 0.15, 3.54, 0.15, 0x31516f);
      box(x + 6.14 * s, 3.6, z - 6.21 * s, 0.67, 0.46, 0.68, milk, gold);
      glow(x + 6.14 * s, 0.298, z - 6.21 * s, 4.44);
      rect(x + 6.14 * s, 0.168, z - 6.21 * s, 0.65, 0.65, 0xcfcaca, 0xcf8646);
    }
  });

  for (const sign of [-1, 1]) {
    for (let i = 0; i < 27; i++) {
      const x = (i - 13) * 6.2;
      if (sign < 0 || (Math.abs(x + 9) > 5 && Math.abs(x + 59.5) > 16.5))
        tree(x, sign * 84.74, 0.75, -0.056);
      if (Math.abs(x - 30) > 7 && Math.abs(x - 46) > 5) tree(sign * 84.74, x, 0.77, -0.056);
      if (i % 2 === 0) {
        rect(x, -1.89, sign * 89, 1.2, 4.1, 0x57d1cd, 0x176484);
        rect(sign * 89, -1.89, x, 3.57, 1.28, 0x66dada, 0x176088);
      }
    }
  }
  // Quays, towpaths and the wake of each bridge.
  for (const z of [23, 37]) {
    for (let i = 0; i < 8; i++) {
      const x = (i - 3.5) * 20;
      box(x, 0.17, z, 12.47, 0.39, 0.48, 0xe9b265);
      for (const d of [-5.11, 5.11]) {
        post(x + d, 0.59, z, 0.61, 1.23, 0.61, ink);
        post(x + d, 1.24, z, 0.61, 0.3, 0.61, milk, gold);
      }
      rect(x, -1.89, z === 23 ? 24.88 : 35.12, 11, 0.46, 0xb1e3c4, 0x1395bd);
    }
  }
  function wheel(x: number, z: number) {
    post(x, -0.98, z, 13, 2.4, 13, 0xb2a288);
    rect(x, 0.22, z - 4, 7, 10, 0xe8ab69);
    for (const s of [-1, 1]) {
      box(x + 2.49 * s, 5.68, z, 0.88, 12.7, 1.76, 0xb6423e, 0xd55346, 0, -s * 0.44);
      box(x + 4.99 * s, 0.75, z, 2, 1.12, 2, red);
    }
    const radius = 9,
      center = 12,
      steps = 14;
    for (let i = 0; i < steps; i++) {
      const a = (i * tau) / steps,
        b = a + (tau / steps) * 0.5;
      const dx = Math.cos(a) * radius,
        dy = Math.sin(a) * radius;
      box(x + dx * 0.5, center + dy * 0.5, z + 0.78, radius, 0.2, 0.26, milk, 0xfcc37f, 0, a);
      for (const sign of [-1, 1])
        box(
          x + Math.cos(b) * 8.8,
          center + Math.sin(b) * 8.8,
          z + sign * 0.87,
          4.17,
          0.49,
          0.38,
          i % 2 ? red : milk,
          i % 2 ? 0xff7974 : mint,
          0,
          b + Math.PI / 2,
        );
      const car = [0xfb604b, 0xffbc35, 0x2caebe][i % 3];
      box(x + dx, center + dy - 0.98, z, 1.86, 1.94, 2.69, car);
      box(x + dx, center + dy - 0.7, z, 1.91, 0.84, 2.74, ink, gold);
    }
    part(stone, x, center, z, 3.51, 3.51, 3.51, lemon, gold);
  }
  wheel(-9, 89);

  function island(x: number, z: number, s: number) {
    disc(x, -1.9, z, s * 2.4, 1, s * 2.1, 0x58dad2, 0x164267);
    post(x, -1.47, z, s * 1.87, 1.17, s * 1.65, 0xffdba2);
    post(x, -0.67, z, s * 1.62, 1.22, s * 1.45, 0x8dc956);
    for (let i = 0; i < 8; i++) {
      const a = (i * tau) / 8;
      part(
        stone,
        x + Math.cos(a) * s * 0.89,
        -0.83,
        z + Math.sin(a) * s * 0.74,
        3.37,
        2.77,
        3.29,
        0x8492a1,
      );
    }
  }
  island(95, 47, 10.5);
  for (let i = 0; i < 5; i++)
    post(95, i * 2.35 + 1.03, 47, 5.22 - 0.43 * i, 2.39, 5.22 - 0.43 * i, i % 2 ? red : milk);
  post(95, 11.69, 47, 5.66, 0.74, 5.66, ink);
  post(95, 13.18, 47, 3.1, 2.33, 3.1, gold, 0xffffb2);
  part(hat, 95, 15.32, 47, 5, 2, 5, red, 0xec354d);
  for (let i = 0; i < 4; i++) tree(89.7 + i * 2.87, 51, 0.8, -0.06);
  for (const [x, z, s] of [
    [-103, -57, 17],
    [59, -106, 14],
    [-83, 101, 12],
    [105, -50, 9],
    [20, 115, 7],
  ]) {
    island(x, z, s);
    for (let i = 0; i < 13; i++)
      tree(x + (random() - 0.5) * s, z + (random() - 0.5) * s, 0.78 + random() * 1.42, -0.06);
  }

  function sail(x: number, z: number) {
    disc(x + 0.9, -1.88, z, 5.75, 1, 10.2, 0x156fa4, 0x0d1c35);
    box(x, -1.3, z, 3.9, 1.63, 8.35, milk);
    box(x, -0.54, z, 3.94, 0.37, 8.37, red, 0xff6c4f);
    box(x, -0.31, z, 3.23, 0.21, 6.56, 0xf6b568);
    box(x, 4, z, 0.25, 9.88, 0.25, ink);
    for (let i = 0; i < 2; i++)
      part(
        gable,
        x + 1.62 - 2.96 * i,
        2.77,
        z,
        2.67,
        5.33,
        0.35,
        i ? lemon : milk,
        undefined,
        -0.38,
        0,
        0,
      );
    for (const s of [-1, 1])
      rect(x + 3.56 * s, -1.73, z + 3.23, 0.4, 9.85, 0xb2f7ff, 0x137e9b, s * 0.34);
  }
  sail(-48, 102);
  sail(113, 9);
  sail(100, -9);
  sail(-103, 39);
  sail(52, -98);
  for (const [x, z] of [
    [-52, 30],
    [28, 30],
    [108, 72],
    [-99, -29],
    [45, 98],
  ]) {
    box(x, -1.14, z, 8, 1.69, 3.37, milk);
    box(x - 0.58, 0.37, z, 4.9, 1.36, 3.07, 0xf25b3d);
    box(x - 0.58, 0.47, z, 4.93, 0.76, 3.12, 0x19537a, gold);
    box(x - 0.58, 1.1, z, 5.8, 0.31, 3.3, milk);
    for (const s of [-1, 1]) rect(x - 6, -1.8, z + s * 2.1, 8, 0.4, 0xc4efee, 0x267a97, s * 0.26);
  }
  for (const x of [-68, -51]) {
    box(x, -0.93, 90, 15.45, 2.41, 17.23, 0xab9480);
    for (let i = 0; i < 3; i++)
      for (let j = 0; j < 4; j++)
        box(
          x - 4.44 + i * 4.41,
          1.54,
          86 + j * 3.16,
          4.01,
          2.43,
          2.67,
          pick([red, milk, 0x319aab, 0x3974c6, lemon]),
        );
    for (const s of [-1, 1]) {
      box(x + 5.87 * s, 5.3, 94, 0.71, 10, 0.77, lemon);
      box(x + 5.87 * s, 5.3, 89, 0.71, 10, 0.77, lemon);
    }
    box(x, 10, 94, 13.8, 1, 1.5, lemon);
    box(x, 10, 89, 13.8, 1, 1.5, lemon);
    box(x, 11, 94, 2.7, 1, 18, lemon);
    box(x, 8, 102, 0.22, 6, 0.22, ink);
    box(x, 5, 102, 1.78, 0.52, 0.52, lemon);
  }
  const shadows = layer(shades, 0x172344, 0.225);
  const pools = layer(halos, 0xff9541, 0.244, true);
  const hemi = new T.HemisphereLight(0xfff9dd, 0x83baf6, 1.8);
  const sun = new T.DirectionalLight(0xffefc3, 1.7);
  sun.position.set(-50, 81, 44);
  scene.add(hemi, sun);
  world.build(scene).name = 'Bay City';
  let previous: boolean | undefined;
  function night(value: boolean) {
    if (value === previous) return;
    previous = value;
    world.night(value);
    shadows.visible = !value;
    pools.visible = value;
    scene.background = new T.Color(value ? 0x132541 : 0x279dc7);
    hemi.intensity = value ? 0.95 : 1.8;
    sun.intensity = value ? 0.4 : 1.7;
  }
  night(false);
  return { night };
}
