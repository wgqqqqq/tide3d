import * as T from '@tide3d/three';
import { frame, gap, route, zone } from './course';
import { Ink } from './kit';

const dark = 0x171a35, steel = 0x514961, ivory = 0xfff6d7,
  orange = 0xff681e, amber = 0xffc538, red = 0xff364b, green = 0x50ffba;

// Gate and advance boards use the same illuminated lane symbols at two scales.
function signal(base: Ink, closed: Ink | null, open: Ink, s: number, x: number, y: number, scale: number) {
  const f = frame(s);
  const p = (u: number, v: number) => f.point(x + scale * u, y + scale * v, 0.43);
  base.box(f.point(x, y, 0.23), 2.84 * scale, 1.94 * scale, 0.36, dark, f.yaw);
  for (const k of [-1, 1]) {
    closed?.q(p(-0.88, -0.63 * k), p(-0.34, -0.63 * k), p(0.88, 0.63 * k), p(0.34, 0.63 * k), red);
    open.q(p(0, -0.74), p(0.85 * k, 0), p(0.85 * k, 0.43), p(0, -0.27), green);
  }
  open.q(p(-0.19, 0.68), p(0.19, 0.68), p(0.19, -0.42), p(-0.19, -0.42), green);
}

function cones() {
  const g = new Ink();
  g.box([0, 0.09, 0], 0.87, 0.16, 0.87, dark);
  for (let i = 0; i < 5; i++) {
    const a = 0.17 + i * 0.2;
    g.pole([0, a, 0], [0, a + 0.2, 0], 0.37 - i * 0.06, i % 2 ? ivory : orange,
      0.31 - i * 0.06, 8, i === 4);
  }
  const cone = g.mesh(), count = 15;
  const row = new T.InstancedMesh(cone.geometry, cone.material, count);
  route.each({ start: zone.start, span: zone.end - zone.start, count }, (f, i) => {
    route.pose(cone, f.s, 0.54, 0.01);
    cone.updateMatrix();
    row.setMatrixAt(i, cone.matrix);
  });
  row.instanceMatrix.needsUpdate = true;
  return row;
}

function barricade(g: Ink, lamps: Ink, s: number) {
  const { point: p, yaw } = frame(s);
  for (const x of [1.14, 5.34]) {
    g.box(p(x, 0.08), 0.56, 0.16, 1.14, dark, yaw);
    g.box(p(x, 0.92), 0.15, 1.72, 0.19, steel, yaw);
    g.box(p(x, 1.65), 0.44, 0.38, 0.29, orange, yaw);
    lamps.box(p(x, 1.67, 0.16), 0.34, 0.27, 0.08, ivory, yaw);
  }
  g.box(p(3.24, 0.94), 5.96, 0.89, 0.32, dark, yaw);
  for (let i = 0; i < 6; i++) {
    const x = 0.39 + i * 0.94;
    for (const k of [-1, 1]) {
      const y = 0.94 + k * 0.36;
      g.q(p(x, 0.94, 0.17), p(x + 0.43, 0.94, 0.17),
        p(x + 0.81, y, 0.17), p(x + 0.38, y, 0.17), i % 2 ? amber : ivory);
    }
  }
}

export function roadworks(scene: T.Scene) {
  const base = new Ink(), closed = new Ink(), open = new Ink(), lamps = new Ink();
  const f = frame(zone.start), p = f.point;
  for (const k of [-1, 1]) {
    const x = k * 6.96;
    base.box(p(x, 2.86), 0.42, 5.68, 0.51, steel, f.yaw);
    base.pole(p(x, 3.36), p(x - k * 1.78, 5.12), 0.11, amber);
    for (let j = 0; j < 4; j++) base.box(p(x, 1 + 0.57 * j), 0.46, 0.27, 0.54, amber, f.yaw);
  }
  base.box(p(0, 5.54), 14.6, 0.82, 0.45, steel, f.yaw);
  for (const k of [-1, 1]) base.box(p(0, 5.54 + k * 0.4), 14.62, 0.11, 0.49, amber, f.yaw);
  signal(base, null, base, zone.start, -3.45, 5.55, 1.1);
  signal(base, closed, open, zone.start, 3.45, 5.55, 1.1);
  for (const d of [63, 31]) {
    const s = zone.start - d, a = frame(s);
    base.box(a.point(7.24, 1.48), 0.18, 2.4, 0.24, dark, a.yaw);
    signal(base, closed, open, s, 7.24, 2.84, 0.82);
  }
  // Painted guide line converges on the cone row. Short strips hug the grade.
  for (let i = 0; i < 8; i++) {
    const s = zone.start - 32 + i * 4;
    const a = frame(s).point, b = frame(s + 3.4).point;
    const x = 6.12 - i * 0.71;
    closed.q(a(x, 0.058), a(x + 0.36, 0.058), b(x - 0.24, 0.058), b(x - 0.6, 0.058), amber);
  }
  route.each({ start: zone.start, span: zone.end - zone.start, count: 14 }, (a) => {
    const b = route.frame(a.s + 3.4);
    closed.q(a.point(5.9, 0.05).toArray(), a.point(4.84, 0.05).toArray(),
      b.point(0.44, 0.05).toArray(), b.point(1.5, 0.05).toArray(), 0xe17a41);
  });
  barricade(closed, lamps, zone.start);
  barricade(closed, lamps, zone.end - 2);
  const root = new T.Group(), restrictions = new T.Group();
  const lights = lamps.mesh(), clear = open.mesh();
  restrictions.add(closed.mesh(), cones(), lights);
  root.add(base.mesh(), restrictions, clear);
  scene.add(root);
  return (s: number, blocked: boolean, tick: number) => {
    const d = gap(zone.start, s);
    root.visible = d > -118 && d < 267;
    restrictions.visible = blocked;
    clear.visible = !blocked;
    lights.visible = tick % 40 < 25;
  };
}
