import * as T from '@tide3d/three';
import { Ink, type V, plus, tint, blend, shadow, sin, cos, PI, full, clamp } from './kit';
import { curvature, route } from './course';
import type { Pilot } from './race';
const coal = 0x101224,
  black = 0x090a18,
  steel = 0x40445e,
  alloy = 0xc5c4d3,
  glass = 0x242340;
export const liveries = [0xff3c19, 0xffce34, 0x22d5eb, 0x9d6bff, 0xefefee, 0x33e9a4];
export function coupe(index: number) {
  const car = new T.Group(),
    b = new Ink(),
    c = liveries[index],
    hi = blend(c, 0xffe5bd, 0.44);
  const body = new T.Group();
  car.add(body);
  shadow(car, 0, 0.12, 1.32, 2.68, 0.062);
  // Each belt joins the next cross-section of the pressed body. +Z is the tail.
  const rows = [
    [-2.27, 0.78, 0.27, 0.43],
    [-2.12, 1, 0.19, 0.54],
    [-1.78, 1.055, 0.16, 0.713],
    [-1.28, 1.08, 0.155, 0.826],
    [-0.84, 1.045, 0.16, 0.78],
    [-0.28, 0.986, 0.17, 0.711],
    [0.58, 1.027, 0.18, 0.745],
    [1.24, 1.121, 0.18, 0.896],
    [1.74, 1.104, 0.202, 0.932],
    [2.08, 1.034, 0.26, 0.866],
    [2.168, 0.956, 0.34, 0.819],
  ];
  const belts = rows.map(
    ([z, w, y, h]) =>
      [
        [0, y, z],
        [w * 0.88, y, z],
        [w * 0.989, y + 0.113, z],
        [w, h - 0.14, z],
        [w * 0.927, h - 0.026, z],
        [w * 0.79, h + 0.012, z],
        [w * 0.625, h + 0.006, z],
        [w * 0.207, h + 0.026, z],
        [w * 0.036, h + 0.027, z],
        [0, h + 0.027, z],
      ] as V[],
  );
  for (const k of [-1, 1]) {
    const f = (p: V): V => [p[0] * k, p[1], p[2]];
    for (let j = 1; j < belts.length; j++) {
      let a = belts[j - 1],
        d = belts[j];
      const hues = [
        black,
        tint(c, 0.41),
        tint(c, k === 1 ? 0.73 : 0.97),
        c,
        hi,
        blend(c, hi, 0.32),
        c,
        index === 0 ? 0x231d30 : tint(c, 0.62),
        c,
      ];
      for (let i = 0; i < a.length - 1; i++) {
        b.q(f(a[i]), f(a[i + 1]), f(d[i + 1]), f(d[i]), hues[i]);
      }
    }
    for (const j of [0, belts.length - 1]) {
      const s = belts[j];
      for (let i = 0; i < s.length - 1; i++)
        b.tri(f([0, 0.54, rows[j][0]]), f(s[i]), f(s[i + 1]), j === 0 ? c : tint(c, 0.87));
    }
    // Door air intakes, skirts, panels and mirrors.
    b.box([k * 1.03, 0.151, 0], 0.106, 0.079, 3.7, coal);
    b.q(
      [k * 1.037, 0.273, -0.46],
      [k * 1.109, 0.72, 0.8],
      [k * 1.098, 0.616, 0.913],
      [k * 1.047, 0.273, 0.3],
      coal,
    );
    b.pole([k * 0.866, 0.798, -0.61], [k * 1.12, 0.857, -0.61], 0.045, coal);
    b.box([k * 1.138, 0.89, -0.61], 0.218, 0.129, 0.158, c, k * 0.13);
    b.box([k * 1.135, 0.89, -0.521], 0.17, 0.081, 0.02, 0x475575, k * 0.13);
    for (const axle of [-1.33, 1.335]) {
      const front = axle < 0,
        w = front ? 1.086 : 1.114,
        r = front ? 0.36 : 0.388;
      const pt = (x: number, y = 0, z = 0): V => [k * x, r + y, axle + z];
      b.pole(pt(w - 0.318), pt(w), r, black, r, 16);
      b.pole(pt(w), pt(w + 0.012), r * 0.777, steel, r * 0.777, 16);
      b.pole(pt(w + 0.014), pt(w + 0.022), r * 0.71, black, r * 0.71, 16);
      b.pole(pt(w + 0.024), pt(w + 0.029), 0.123, alloy, 0.123, 9);
      for (let j = 0; j < 6; j++) {
        const a = (j * PI) / 3;
        b.pole(
          pt(w + 0.028),
          pt(w + 0.028, 0.67 * r * sin(a), 0.67 * r * cos(a)),
          0.013,
          alloy,
          0.037,
          4,
          false,
        );
      }
      b.pole(pt(w + 0.033), pt(w + 0.042), 0.061, 0xff7f26, 0.061, 7);
    }
  }
  b.box([0, 0.198, -2.17], 1.975, 0.09, 0.303, coal);
  b.box([0, 0.324, -2.266], 1.47, 0.139, 0.036, black);
  for (const k of [-1, 1]) {
    b.box([k * 0.702, 0.496, -2.151], 0.488, 0.067, 0.075, 0xf1fbff, k * 0.22);
    b.box([k * 0.712, 0.615, 2.116], 0.609, 0.26, 0.102, coal, -k * 0.162);
  }
  // Wrap-around glass and roof pillars.
  const roof = [
    [-1.04, 0.831, 0.783],
    [-0.465, 0.666, 1.244],
    [-0.23, 0.65, 1.303],
    [0.41, 0.657, 1.295],
    [0.644, 0.686, 1.241],
    [1.449, 0.826, 0.909],
  ];
  for (let i = 1; i < roof.length; i++) {
    const [z, w, h] = roof[i - 1],
      [Z, W, H] = roof[i];
    const a: V = [-w, h, z],
      d: V = [w, h, z],
      e: V = [W, H, Z],
      f: V = [-W, H, Z];
    const top = i === 1 || i === 5 ? glass : i === 2 ? hi : c,
      low = i === 5 ? 0x100f27 : i === 1 ? 0x62698d : top;
    b.q(a, d, e, f, top, top, low, low);
    for (const k of [-1, 1]) {
      b.q(
        [k * w, h, z],
        [k * W, H, Z],
        [k * 0.888, 0.735, Z],
        [k * 0.879, 0.741, z],
        0x705170,
        0x534068,
        0x181a33,
        0x191e3c,
      );
      b.pole(
        [k * w, h, z],
        [k * W, H, Z],
        i === 5 ? 0.056 : 0.025,
        c,
        i === 5 ? 0.07 : 0.025,
        5,
        false,
      );
      if (i > 1 && i < 5 && index === 0)
        b.q(
          [k * 0.033, h + 0.006, z],
          [k * 0.199, h + 0.006, z],
          [k * 0.199, H + 0.006, Z],
          [k * 0.033, H + 0.006, Z],
          coal,
        );
      if (i === 4) b.pole([k * w, h, z], [k * 0.901, 0.74, z + 0.1], 0.04, coal);
    }
  }
  // Deck cooling slats and mirror reflection on the back window.
  for (let i = 0; i < 6; i++) {
    const z = 0.817 + i * 0.099,
      y = 1.252 - (z - 0.644) * 0.412;
    b.box([0, y, z], 1.26 + i * 0.024, 0.018, 0.056, 0x090e22);
  }
  b.box([0, 1.232, 0.682], 1.35, 0.018, 0.034, 0xff9d65);
  b.box([0, 0.632, 2.174], 1.91, 0.269, 0.04, black);
  b.box([0, 0.856, 2.114], 1.797, 0.033, 0.051, hi);
  b.box([0, 0.301, 2.105], 1.93, 0.224, 0.182, coal);
  b.box([0, 0.199, 2.087], 1.93, 0.089, 0.236, black);
  b.box([0, 0.193, 2.207], 1.84, 0.021, 0.01, c);
  for (let i = -3; i <= 3; i++) b.box([i * 0.152, 0.244, 2.208], 0.043, 0.181, 0.121, steel);
  for (const k of [-1, 1]) {
    b.box([k * 0.833, 0.786, 2.124], 0.387, 0.036, 0.049, hi, -k * 0.2);
    for (let j = 0; j < 2; j++) {
      const x = k * (0.668 + j * 0.171);
      b.pole([x, 0.322, 2.151], [x, 0.322, 2.244], 0.085, alloy, 0.082, 10);
      b.pole([x, 0.322, 2.245], [x, 0.322, 2.254], 0.066, black, 0.069, 10);
    }
    b.box([k * 0.689, 0.661, 2.203], 0.478, 0.086, 0.014, 0xff1529);
    b.box([k * 0.694, 0.686, 2.214], 0.46, 0.027, 0.013, 0xffc3a9);
    b.box([k * 0.689, 0.574, 2.2], 0.493, 0.031, 0.014, 0xf42842);
    b.box([k * 0.32, 0.67, 2.203], 0.214, 0.029, 0.013, 0xff3354);
    b.box([k * 0.953, 0.454, 2.134], 0.112, 0.037, 0.033, 0xff481d);
    b.pole([k * 0.57, 0.886, 1.8], [k * 0.636, 1.152, 1.96], 0.048, coal, 0.04, 4);
    b.box([k * 1.034, 1.161, 1.928], 0.042, 0.155, 0.36, coal);
    b.box([k * 1.06, 1.19, 1.931], 0.017, 0.067, 0.266, c);
  }
  b.box([0, 1.161, 1.942], 2.055, 0.064, 0.284, 0x17172b);
  b.box([0, 1.195, 1.878], 2.031, 0.012, 0.052, tint(c, 0.92));
  b.box([0, 0.445, 2.214], 0.466, 0.142, 0.024, alloy);
  b.box([0, 0.443, 2.229], 0.43, 0.103, 0.013, coal);
  for (let i = -2; i <= 2; i++) b.box([i * 0.074, 0.44, 2.239], 0.037, 0.058, 0.008, glaze);
  b.box([0, 0.681, 2.209], 0.099, 0.077, 0.028, brass);
  body.add(b.mesh());
  const flame = new Ink(),
    brakes = new Ink();
  for (const k of [-1, 1]) {
    for (let j = 0; j < 2; j++) {
      const x = k * (0.668 + j * 0.171);
      flame.pole([x, 0.322, 2.26], [x, 0.325, 3.22], 0.068, 0x26aaff, 0, 6, false);
      flame.pole([x, 0.322, 2.275], [x, 0.325, 2.833], 0.077, 0xc9ffff, 0, 6, false);
    }
    brakes.box([k * 0.689, 0.644, 2.234], 0.515, 0.148, 0.018, 0xff3950);
    brakes.box([k * 0.689, 0.662, 2.246], 0.456, 0.047, 0.018, 0xffddd9);
  }
  const fire = flame.mesh(),
    stop = brakes.mesh();
  fire.visible = stop.visible = false;
  body.add(fire, stop);
  return { car, body, fire, stop };
}
const glaze = 0xffefcb,
  brass = 0xffca6a;


export function placeCar(model: ReturnType<typeof coupe>, a: Readonly<Pilot>, boost = false) {
  route.pose(model.car, a.s, a.x, 0.022, -a.vx * 0.014);
  model.body.rotation.z = clamp(curvature(a.s) * a.v * a.v * 0.00077 + a.vx * 0.006, -0.092, 0.092);
  model.body.rotation.x = a.braking && a.v > 0 ? -0.034 : 0;
  model.fire.visible = boost;
  model.stop.visible = a.braking;
}
