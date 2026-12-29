import * as T from '@tide3d/three';
import { V, Ink, plus, full, cos, sin, seed, abs, tint, mix, blend, PI, clamp } from './kit';
import { center, frame, curvature, pads, length, lineup, grid } from './course';
import { balloon } from './sky';
const indigo = 0x20203e,
  rose = 0xfe3950,
  snow = 0xfff2cf,
  lemon = 0xffbe39,
  cyan = 0x44f7ff;
const letters: Record<string, string> = {
  S: '1111110000111110000111111',
  O: '1111110001100011000111111',
  L: '1000010000100001000011111',
  A: '0111010001111111000110001',
  R: '1111010001111101010010010',
};
function gate(g: Ink) {
  const f = frame(0),
    p = f.point;
  for (const k of [-1, 1]) {
    g.box(p(k * 7.06, 3.52), 0.62, 7.1, 1.16, indigo);
    g.box(p(k * 7.06, 3.53, 0.63), 0.29, 6.62, 0.07, rose);
    for (let j = 0; j < 4; j++) g.box(p(k * 7.06, 0.38 + 0.54 * j, 0.685), 0.32, 0.2, 0.056, snow);
    g.pole(p(k * 6.8, 4.3), p(k * 5.43, 6.15), 0.134, indigo);
  }
  g.box(p(0, 6.6), 15.5, 1.64, 1.1, 0x151934);
  g.box(p(0, 7.47), 15.5, 0.128, 1.18, rose);
  g.box(p(0, 5.79), 15.2, 0.06, 1.17, cyan);
  for (let i = 0; i < 6; i++) {
    const char = letters['SOLARA'[i]];
    for (let j = 0; j < 25; j++)
      if (char[j] === '1') {
        const y = 2 - Math.floor(j / 5);
        g.box(
          p((i - 2.5) * 1.265 + ((j % 5) - 2) * 0.201 + y * 0.057, 6.63 + y * 0.2, 0.58),
          0.205,
          0.202,
          0.07,
          snow,
        );
      }
  }
  for (let k of [-1, 1])
    for (let i = 0; i < 3; i++) {
      let x = k * (4.36 + i * 0.936);
      for (let h of [-1, 1])
        g.q(
          p(x, 6.61, 0.636),
          p(x + k * 0.49, 6.61 + h * 0.54, 0.636),
          p(x + k * 1.04, 6.61 + h * 0.54, 0.636),
          p(x + k * 0.55, 6.61, 0.636),
          i === 1 ? rose : lemon,
        );
    }
}
function palm(g: Ink, p: V, r: () => number, scale: number, dir: number) {
  const h = scale * (0.8 + r() * 0.4);
  const elbow = plus(p, [dir * 0.28, h * 0.51, 0.2]),
    crown = plus(p, [dir * 1.35, h, 0.34]);
  g.pole(p, elbow, 0.23, 0x583243, 0.168, 6, false);
  g.pole(elbow, crown, 0.168, 0x9c5941, 0.124, 6, false);
  const yaw = r() * full;
  for (let j = 0; j < 10; j++) {
    const a = j * 2.4 + yaw,
      len = (0.33 + r() * 0.25) * h,
      lift = (j % 3) * 0.14;
    const u: V = [cos(a), 0, sin(a)],
      side: V = [sin(a), 0, -cos(a)];
    const f = (d: number, y: number, x = 0) =>
      plus(plus(plus(crown, u, d * len), [0, y * len, 0]), side, x * len);
    const a1 = f(0.43, 0.19 + lift),
      b = f(0.72, 0.105 + lift),
      c = f(1, -0.31 + lift);
    const base = [0x075e59, 0x0b7667, 0x109077, 0x19625b][j % 4];
    for (const k of [-1, 1]) {
      const color = k === 1 ? base : tint(base, 1.32);
      const wing = f(0.44, 0.11 + lift, 0.118 * k),
        tip = f(0.7, 0.01 + lift, 0.099 * k);
      g.tri(crown, a1, wing, color);
      g.q(a1, b, tip, wing, color);
      g.tri(b, c, tip, blend(color, 0xffd064, 0.16));
    }
  }
}
function cliff(g: Ink, p: V, h: number, w: number, r: () => number) {
  const n = 8;
  const ring = Array.from({ length: n }, (_, i) => {
    const a = (full * i) / n;
    return [w * (0.77 + r() * 0.24) * cos(a), r() * 0.16, w * (0.8 + r() * 0.25) * sin(a)] as V;
  });
  const bands = [
    [0, 1.3],
    [0.6, 1.03],
    [0.745, 1.025],
    [0.78, 0.98],
    [0.91, 0.91],
    [0.925, 0.96],
    [1, 0.8],
  ];
  const pal = [0x88445e, 0xba5b54, 0xffaa64, 0xd97650, 0x516a56, 0x389066, 0x8ab65d];
  const f = (i: number, j: number): V => {
    const v = ring[i % n];
    return plus(p, [v[0] * bands[j][1], (bands[j][0] + v[1]) * h, v[2] * bands[j][1]]);
  };
  for (let i = 0; i < n; i++) {
    const l = 0.76 + 0.4 * r();
    for (let j = 1; j < bands.length; j++)
      g.q(f(i, j - 1), f(i, j), f(i + 1, j), f(i + 1, j - 1), tint(pal[j - 1], l));
    g.tri(f(i, 6), f(i + 1, 6), plus(p, [0, h * 1.087, 0]), tint(pal[6], l));
  }
}
function markers(g: Ink, s: number, turn: number) {
  const f = frame(s),
    side = turn > 0 ? -1 : 1;
  const p = (x: number, y: number) => f.point(side * 7.36 + x, y);
  g.box(p(0, 1.88), 2.4, 1.34, 0.18, indigo, f.yaw);
  for (let k of [-1, 1]) {
    g.pole(p(k * 0.92, 0), p(k * 0.92, 1.4), 0.071, 0x4c4360);
    const x = k * 0.49;
    for (const j of [-1, 1]) {
      const a = (m: number, n: number) => f.point(side * (7.36 + x + m), 1.89 + n * j, 0.113);
      g.q(a(-0.52, 0), a(0.018, 0.54), a(0.48, 0.54), a(-0.07, 0), lemon);
    }
  }
}
function road(g: Ink, s: number, e: number, j: number) {
  const p = frame(s).point,
    q = frame(e).point;
  const ribbon = (left: number, right: number, y: number, Y: number, c: number, c2 = c) =>
    g.q(p(left, y), p(right, Y), q(right, Y), q(left, y), c, c2, c2, c);
  const mid = j % 2 ? 0x47435c : 0x48445e;
  ribbon(-5.94, -4.9, 0, 0, 0x292c45, 0x3b3b53);
  ribbon(-4.9, 0, 0, 0, 0x3b3b53, mid);
  ribbon(0, 4.9, 0, 0, mid, 0x3b3b53);
  ribbon(4.9, 5.94, 0, 0, 0x3b3b53, 0x292c45);
  for (const k of [-1, 1]) {
    const x = k * 6;
    ribbon(k * 5.94, k * 6.07, 0.003, 0.016, snow);
    ribbon(k * 6.07, k * 6.66, 0.015, 0.062, j % 2 === 0 ? 0xff384d : 0xffeacd);
    ribbon(k * 6.66, k * 7.1, 0.062, 0.063, 0x8680a0);
    ribbon(k * 7.1, k * 7.15, 0.066, -0.6, 0x33304e);
    if (j % 3 === 1) ribbon(k * 1.987, k * 2.097, 0.012, 0.012, 0xfff7da);
    for (const off of [2.66, 4.21]) ribbon(k * off, k * (off + 0.229), 0.006, 0.006, 0x38374d);
    const c = j % 9 === 3 ? 0xff7759 : 0xffe5bd;
    ribbon(k * 6.77, k * 6.77, 0.082, 0.445, 0x252841);
    ribbon(k * 6.77, k * 6.78, 0.444, 0.623, c);
    ribbon(k * 6.77, k * 6.78, 0.621, 0.683, indigo);
    ribbon(k * 6.77, k * 7.04, 0.682, 0.682, 0xd6cad0);
    if (j % 4 === 1) g.box(p(k * 6.88, 0.712), 0.138, 0.231, 0.129, rose);
  }
  if (j % 3 === 0) g.box(p(0, -5.5), 1.3, 10, 1.59, 0x404160);
  if (j % 25 === 0)
    for (const k of [-1, 1]) {
      const base = k * 7.21;
      g.pole(p(base, 0.46), p(base, 5.4), 0.053, indigo);
      const hue = j % 50 === 0 ? 0xff382c : 0x0fb7ba;
      g.q(
        p(base, 5.4),
        p(base + k * 1.04, 5.6, -0.15),
        p(base + k * 0.96, 2.14, -0.31),
        p(base, 1.77),
        hue,
      );
      for (let i = 0; i < 3; i++) {
        const y = 4.5 - 0.5 * i;
        g.q(
          p(base + k * 0.12, y),
          p(base + k * 0.87, y + 0.37, -0.12),
          p(base + k * 0.87, y + 0.14, -0.12),
          p(base + k * 0.12, y - 0.23),
          snow,
        );
      }
    }
}
export function buildTrack(scene: T.Scene) {
  const n = Math.ceil(length / 3.22),
    step = length / n,
    r = seed(293);
  const centre = new Ink();
  gate(centre);
  for (let i = 0; i < 26; i++)
    for (let j = 0; j < 3; j++) {
      const x = (i - 13) * 0.45,
        z = j * 0.45;
      const p = frame(z).point,
        q = frame(z + 0.45).point;
      centre.q(
        p(x, 0.023),
        p(x + 0.451, 0.023),
        q(x + 0.451, 0.023),
        q(x, 0.023),
        (i + j) % 2 ? snow : indigo,
      );
    }
  const { agents, offset } = lineup();
  for (let i = 0; i <= agents.length; i++) {
    const f = frame(i === 0 ? grid : agents[i - 1].s);
    const x = i === 0 ? 0 : agents[i - 1].side * offset;
    for (let k of [-1, 1])
      centre.box(f.point(x + k * 1.48, 0.018, -1.7), 0.075, 0.014, 1.67, snow, f.yaw);
    centre.box(f.point(x, 0.019, -2.52), 3, 0.01, 0.085, snow, f.yaw);
  }
  for (const pad of pads) {
    for (let j = -1; j <= 1; j++) {
      let f = frame(pad.s + 1.95 * j);
      const p = (x: number, z: number) => f.point(pad.x + x, 0.059, z);
      for (let k of [-1, 1]) {
        centre.q(
          p(0, -0.89),
          p(1.26 * k, -0.13),
          p(1.26 * k, 0.56),
          p(0, -0.22),
          0x33c5ff,
          0x008cf7,
          0x4eeeff,
          0xabffff,
        );
        centre.q(p(0, -0.89), p(1.26 * k, -0.13), p(1.26 * k, 0.005), p(0, -0.745), 0xd9ffff);
      }
    }
  }
  scene.add(centre.mesh());
  const hills = new Ink();
  // Radius includes the wide cliff base. Check both sides of every hairpin.
  const spine = Array.from({ length: Math.ceil(length) }, (_, i) => center(i));
  const clearance = (p: V) => {
    let d2 = Infinity;
    for (const a of spine) d2 = Math.min(d2, (p[0] - a[0]) ** 2 + (p[2] - a[2]) ** 2);
    return Math.sqrt(d2) - 8;
  };
  const island = (point: V, height: number, width: number) => {
    const reach = Math.min(width, clearance(point) / 1.36);
    if (reach > 1.5) cliff(hills, point, Math.min(height, reach * 2.55), reach, r);
  };
  for (let j = 0; j < 42; j++) {
    let f = frame((length * j) / 42);
    const p = f.point(j === 5 || j === 10 ? -24 : 18 + r() * 17);
    p[1] = -6;
    island(p, 10 + r() * 21, 7 + r() * 7);
  }
  for (let j = 0; j < 34; j++) {
    const f = frame((length * j) / 34),
      p = f.point(12 + r() * 4);
    p[1] = -4;
    island(p, 6 + r() * 4.8, 4 + r() * 2.3);
  }
  // Lighthouse off the first bend.
  const tower: V = [-54, -3, -94];
  cliff(hills, tower, 6.5, 10, r);
  const m = (y: number) => plus(tower, [0, y, 0]);
  for (let i = 0; i < 5; i++)
    hills.pole(
      m(6.3 + i * 2.68),
      m(9 + i * 2.68),
      2.61 - i * 0.19,
      i % 2 ? rose : snow,
      2.42 - i * 0.19,
      12,
    );
  hills.pole(m(19.7), m(20.45), 2.63, indigo, 2.63, 14);
  hills.pole(m(20.45), m(23), 1.46, 0xffec89, 1.46, 14);
  hills.pole(m(23), m(24.88), 2.25, rose, 0.1, 13);
  hills.pole(m(24), m(26), 0.136, indigo);
  for (let j = 0; j < 11; j++) {
    const p = frame((length * j) / 11).point(-40 - r() * 50);
    if (clearance(p) < 3.3) continue;
    p[1] = -1.88;
    hills.box(p, 5, 0.56, 1.31, snow);
    hills.pole(p, plus(p, [0, 7, 0]), 0.067, indigo);
    hills.tri(plus(p, [0, 1, 0]), plus(p, [-2.27, 1, 0]), plus(p, [0, 6.77, 0]), snow);
    hills.tri(
      plus(p, [0.17, 0.82, 0]),
      plus(p, [2.9, 0.82, 0]),
      plus(p, [0.17, 6.5, 0]),
      j % 2 ? rose : lemon,
    );
  }
  balloon(hills, -115, 26, -110, 6.5, 0xef2957);
  balloon(hills, -117, 20, -142, 3.8, 0x367abb);
  balloon(hills, -72, 24, 118, 5.4, 0xcc346c);
  balloon(hills, 270, 32, 198, 6.2, 0xed3472);
  scene.add(hills.mesh());
  const sectors = [];
  for (let start = 0; start < n; start += 18) {
    const chunk = new Ink();
    for (let j = start; j < Math.min(n, start + 18); j++) {
      const s = j * step;
      road(chunk, s, s + step, j);
      if (j % 11 === 2 && abs(curvature(s)) > 0.0105) markers(chunk, s, curvature(s));
      if (j % 6 === 3 || (s > length - 37 && j % 3 === 1)) {
        const k = j % 12 === 3 ? -1 : 1;
        const p = frame(s).point(k * (7.7 + r()), -0.85);
        palm(chunk, p, r, 6.2 + r() * 4.7, -k);
      }
    }
    const node = chunk.mesh();
    scene.add(node);
    sectors.push({ s: (start + 9) * step, node });
  }
  return sectors;
}
