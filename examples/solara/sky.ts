import * as T from '@tide3d/three';
import { Ink, V, seed, plus, full, cos, sin, blend, tint, unit, cross, clamp } from './kit';
export function horizon(scene: T.Scene) {
  const r = seed(71);
  const rig = new T.Group();
  scene.add(rig);
  const sky = new Ink();
  const sphere = (a: number, y: number, d: number): V => [sin(a) * d, y * d, -cos(a) * d];
  const rows = [
    [-1, 0xffc0a1],
    [-0.01, 0xffd090],
    [0.046, 0xffc57e],
    [0.145, 0xff936b],
    [0.22, 0xec7592],
    [0.33, 0x9f72c2],
    [0.5, 0x5756ae],
    [0.85, 0x243c90],
    [2, 0x0d1c50],
  ];
  const sun = -0.49;
  for (let i = 1; i < rows.length; i++) {
    const [y, h] = rows[i - 1],
      [Y, H] = rows[i];
    for (let j = 0; j < 100; j++) {
      const u = (full * j) / 100,
        v = (full * (j + 1)) / 100;
      const col = (a: number, f: number, c: number) =>
        blend(c, 0xffe897, Math.exp((cos(a - sun) - 1) * 18 - f * f * 16) * 0.94);
      sky.q(
        sphere(u, y, 490),
        sphere(v, y, 490),
        sphere(v, Y, 490),
        sphere(u, Y, 490),
        col(u, y, h),
        col(v, y, h),
        col(v, Y, H),
        col(u, Y, H),
      );
    }
  }
  // Strata of apricot-lit clouds.
  for (let i = 0; i < 72; i++) {
    const a = r() * full,
      h = 0.04 + r() * 0.349,
      span = 0.04 + 0.23 * r();
    for (let j = 0; j < 3; j++) {
      const x = a + r() * 0.112,
        y = h + 0.009 * j,
        w = span * (1 - j * 0.18),
        v = 0.004 + r() * 0.01;
      sky.q(
        sphere(x, y, 423),
        sphere(x + w, y, 423),
        sphere(x + w * 0.81, y + v, 423),
        sphere(x + w * 0.39, y + v, 423),
        j === 0 ? 0xffc282 : h > 0.17 ? 0xee93a7 : 0xffcf9b,
      );
    }
  }
  const o = sphere(sun, 0.157, 374);
  for (let j = 0; j < 80; j++) {
    const p = (n: number): V => [
      o[0] + 34 * cos((n * full) / 80),
      o[1] + 34 * sin((n * full) / 80),
      o[2] - 17 * cos((n * full) / 80),
    ];
    sky.tri(o, p(j), p(j + 1), 0xfffadb, 0xfff4b0, 0xfff4b0);
  }
  for (let layer = 0; layer < 3; layer++) {
    const d = 330 - layer * 40;
    const p = (j: number): V => {
      const a = (j * full) / 178;
      const h =
        (0.041 +
          0.031 * cos(a * 15 + layer) +
          0.066 * sin(a * 4 - layer * 2.4) ** 2 +
          0.029 * cos(a * 37 + layer)) *
        (1 - layer * 0.205);
      return sphere(a, h * (1 - 0.73 * Math.exp((cos(a + 0.37) - 1) * 26)) - 0.015, d);
    };
    const col = [0xe5899b, 0xac6c9c, 0x785789][layer];
    for (let j = 0; j < 178; j++) {
      const u = p(j),
        v = p(j + 1),
        l: V = [u[0], -16, u[2]],
        m: V = [v[0], -16, v[2]];
      sky.tri(u, v, l, col, col, blend(col, 0xffad94, 0.5));
      sky.tri(v, l, m, tint(col, 0.95), blend(col, 0xffae91, 0.49), blend(col, 0xffae91, 0.5));
    }
  }
  // The sea extends below the mountains. The reflection follows the sun.
  const horizon = [-16, -6, -3, -2, -1, -0.62, -0.37, -0.21, -0.11, -0.06, 0];
  for (let i = 1; i < horizon.length; i++) {
    const low = horizon[i - 1],
      high = horizon[i];
    const color = (a: number, t: number) => {
      const c = blend(0x108ba4, 0xffbd9c, Math.exp(t * 19));
      return blend(c, 0xffdf80, Math.exp((cos(a - sun) - 1) * 65) * Math.exp(t * 4));
    };
    for (let j = 0; j < 112; j++) {
      const a = (j * full) / 112,
        b = ((j + 1) * full) / 112;
      const u: V = sphere(a, low, 223),
        v: V = sphere(b, low, 223),
        w: V = sphere(b, high, 223),
        q: V = sphere(a, high, 223);
      sky.q(u, v, w, q, color(a, low), color(b, low), color(b, high), color(a, high));
    }
  }
  const plain = new T.MeshBasicMaterial({ vertexColors: true, fog: false, side: T.DoubleSide });
  const backdrop = sky.mesh(plain);
  backdrop.frustumCulled = false;
  rig.add(backdrop);
  scene.background = new T.Color(0x1c4376);
  scene.fog = new T.Fog(0xe9a2a9, 64, 222);
  const sea = new Ink();
  // At sea level waves are tied to world coordinates, not the camera.
  sea.q(
    [-400, -2.1, -480],
    [720, -2.1, -480],
    [720, -2.1, 500],
    [-400, -2.1, 500],
    0x2ba2b6,
    0x206c9f,
    0x46e2d7,
    0x20b7c6,
  );
  const rand = seed(51);
  for (let j = 0; j < 810; j++) {
    const x = -175 + rand() * 580,
      z = -310 + rand() * 608;
    const w = 1 + rand() * 9,
      d = 0.12 + rand() * 0.6;
    const c = rand() < 0.24 ? 0xffddae : 0x7adee0;
    sea.q(
      [x, -2.05, z],
      [x + w, -2.05, z],
      [x + w * 0.88, -2.05, z + d],
      [x + w * 0.11, -2.05, z + d],
      c,
    );
  }
  scene.add(sea.mesh());
  const birds = new Ink();
  for (let i = 0; i < 8; i++) {
    const x = r() * 17 - 9,
      y = 9 + i * 0.66 + r() * 2,
      z = -56 - r() * 26;
    for (const k of [-1, 1])
      birds.tri([x, y, z], [x + 1.1 * k, y + 0.62, z], [x + 0.42 * k, y + 0.11, z], 0x46305d);
  }
  rig.add(birds.mesh(plain));
  return rig;
}
export function balloon(g: Ink, x: number, y: number, z: number, s: number, hue: number) {
  const layers = [
    [0, 0.27],
    [0.5, 0.62],
    [1.05, 0.97],
    [1.71, 1.02],
    [2.34, 0.72],
    [2.62, 0.28],
    [2.67, 0],
  ];
  for (let i = 0; i < 16; i++)
    for (let j = 1; j < layers.length; j++) {
      const f = (u: number, v: number): V => [
        x + s * layers[v][1] * cos((u * full) / 16),
        y + s * layers[v][0],
        z + s * layers[v][1] * sin((u * full) / 16),
      ];
      const h = tint(i % 2 ? hue : 0xffe7aa, 0.8 + 0.18 * cos((i * full) / 16));
      g.q(f(i, j - 1), f(i, j), f(i + 1, j), f(i + 1, j - 1), h);
    }
  g.box([x, y - 0.31 * s, z], s * 0.275, s * 0.34, s * 0.275, 0x503754);
}
