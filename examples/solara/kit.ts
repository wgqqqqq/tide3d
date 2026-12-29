import * as T from '@tide3d/three';
export type V = [number, number, number];
export const { sin, cos, PI, sqrt, abs, min, max, atan2 } = Math,
  full = PI * 2;
export const clamp = (n: number, lo: number, hi: number) => max(lo, min(hi, n));
export const mix = (a: number, b: number, f: number) => a + (b - a) * f;
export const mod = (n: number, l: number) => ((n % l) + l) % l;
export const plus = (v: V, u: V, k = 1): V => [v[0] + u[0] * k, v[1] + u[1] * k, v[2] + u[2] * k];
export const cross = (a: V, b: V): V => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
export const unit = (a: V): V => {
  let n = 1 / (Math.hypot(...a) || 1);
  return [a[0] * n, a[1] * n, a[2] * n];
};
export function seed(n: number) {
  return () => ((n = (Math.imul(n, 1664525) + 1013904223) | 0) >>> 0) / 4294967296;
}
export function tint(a: number, k: number) {
  return (
    (min(255, (a >> 16) * k) << 16) |
    (min(255, ((a >> 8) & 255) * k) << 8) |
    (min(255, (a & 255) * k) | 0)
  );
}
export function blend(a: number, b: number, t: number) {
  return (
    (mix(a >> 16, b >> 16, t) << 16) |
    (mix((a >> 8) & 255, (b >> 8) & 255, t) << 8) |
    (mix(a & 255, b & 255, t) | 0)
  );
}
const palette = new Map<number, T.Color>();
const matte = new T.MeshBasicMaterial({ vertexColors: true, side: T.DoubleSide });
// Bake flat faces to indexed vertex colours. One scene node per road sector.
export class Ink {
  pos: number[] = [];
  col: number[] = [];
  idx: number[] = [];
  vertex(p: V, h: number) {
    let c = palette.get(h);
    if (!c) {
      c = new T.Color(h);
      palette.set(h, c);
    }
    this.pos.push(p[0], p[1], p[2]);
    this.col.push(c.r, c.g, c.b);
  }
  tri(a: V, b: V, c: V, h: number, j = h, k = h) {
    let i = this.pos.length / 3;
    this.vertex(a, h);
    this.vertex(b, j);
    this.vertex(c, k);
    this.idx.push(i, i + 1, i + 2);
  }
  q(a: V, b: V, c: V, d: V, h: number, j = h, k = h, l = h) {
    let i = this.pos.length / 3;
    this.vertex(a, h);
    this.vertex(b, j);
    this.vertex(c, k);
    this.vertex(d, l);
    this.idx.push(i, i + 1, i + 2, i, i + 2, i + 3);
  }
  box(p: V, w: number, h: number, d: number, col: number, rot = 0) {
    let u: V = [(cos(rot) * w) / 2, 0, (-sin(rot) * w) / 2],
      v: V = [(sin(rot) * d) / 2, 0, (cos(rot) * d) / 2];
    let c = plus(p, [0, h / 2, 0]),
      a = plus(plus(c, u, -1), v, -1),
      b = plus(plus(c, u), v, -1),
      e = plus(plus(c, u), v),
      f = plus(plus(c, u, -1), v);
    const drop = (q: V) => plus(q, [0, -h, 0]);
    const A = drop(a),
      B = drop(b),
      E = drop(e),
      F = drop(f);
    this.q(a, b, e, f, col);
    this.q(f, e, E, F, tint(col, 0.8));
    this.q(a, f, F, A, tint(col, 0.91));
    this.q(b, e, E, B, tint(col, 0.65));
    this.q(a, b, B, A, tint(col, 0.78));
    this.q(A, B, E, F, tint(col, 0.48));
  }
  pole(a: V, b: V, r: number, c: number, r2 = r, n = 7, cap = true) {
    const dir = unit(plus(b, a, -1)),
      x = unit(cross(dir, abs(dir[1]) > 0.93 ? [0, 0, 1] : [0, 1, 0])),
      z = cross(dir, x);
    const p = (o: V, i: number, size: number) =>
      plus(plus(o, x, cos((i * full) / n) * size), z, sin((i * full) / n) * size);
    let u = p(a, 0, r),
      v = p(b, 0, r2);
    for (let i = 1; i <= n; i++) {
      let s = p(a, i, r),
        t = p(b, i, r2);
      let color = tint(c, 0.8 + 0.2 * cos((full * i) / n + 1));
      if (r2 > 0) this.q(u, s, t, v, color);
      else this.tri(u, s, b, color);
      if (cap) {
        this.tri(a, s, u, tint(c, 0.57));
        if (r2 > 0) this.tri(b, v, t, c);
      }
      u = s;
      v = t;
    }
  }
  mesh(material = matte) {
    const g = new T.BufferGeometry();
    g.setAttribute('position', new T.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('color', new T.Float32BufferAttribute(this.col, 3));
    g.setIndex(this.idx);
    g.computeVertexNormals();
    return new T.Mesh(g, material);
  }
}
export function at(node: T.Object3D, p: V) {
  node.position.set(...p);
  return node;
}
export function shadow(parent: T.Object3D, x: number, z: number, w: number, d: number, y = 0.034) {
  for (let j = 0; j < 3; j++) {
    const disk = new T.Mesh(
      new T.CircleGeometry(1, 23),
      new T.MeshBasicMaterial({
        color: 0x101026,
        transparent: true,
        opacity: 0.24 + j * 0.12,
        depthWrite: false,
      }),
    );
    disk.rotation.x = -PI / 2;
    disk.scale.set(w * (1.18 - j * 0.15), d * (1.2 - j * 0.14), 1);
    disk.position.set(x, y + j * 0.002, z);
    parent.add(disk);
  }
}
