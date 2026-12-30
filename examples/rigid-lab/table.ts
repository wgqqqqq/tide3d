import * as T from '@tide3d/three';
import type { Level } from '@tide3d/engine';

export const ink = 0x0e1835,
  gold = 0xffcc55,
  mint = 0x5cffe3,
  pink = 0xff8798;
export const colors = [mint, gold, pink];

export function table(level: Level<'physics'>, mode: number) {
  const sun = new T.DirectionalLight(0xfff2da, 2.8);
  sun.position.set(-5, 9, 6);
  level.add(sun, new T.HemisphereLight(0xe4eeff, 0x9d91ff, 1.45));
  const cube = level.own(new T.BoxGeometry());
  const disk = level.own(new T.CylinderGeometry(1, 1, 1, 32));
  const mats = new Map<number, T.Material>();
  function material(color: number, lit = false) {
    const id = lit ? color + 0x1000000 : color;
    let m = mats.get(id);
    if (!m) {
      m = level.own(
        lit
          ? new T.MeshStandardMaterial({ color, metalness: 0.38, roughness: 0.4 })
          : new T.MeshBasicMaterial({ color }),
      );
      mats.set(id, m);
    }
    return m;
  }
  function part(
    root: T.Object3D,
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    d: number,
    color: number,
    lit = false,
    round = false,
  ) {
    const node = new T.Mesh(round ? disk : cube, material(color, lit));
    node.position.set(x, y, z);
    node.scale.set(w, h, d);
    root.add(node);
    return node;
  }
  const root = level.root;
  const steel = 0x466088,
    blue = 0x233e60;
  const base = part(root, 0, -0.34, 0, 10.95, 0.43, 5.73, blue, true);
  part(root, 0, -0.192, 0, 11, 0.065, 5.78, 0x6190cf);
  part(root, 0, -0.12, 0, 10.96, 0.18, 5.7, ink);
  part(root, 0, -0.05, 0, 10.18, 0.1, 5.1, 0x102443);
  level.body(base, { type: 'static', size: [10.95, 0.68, 5.73] });
  for (let i = -9; i <= 9; i++) {
    part(root, i * 0.5, 0.007, 0, 0.014, 0.011, 4.72, blue);
    for (const z of [-1, 1])
      part(root, i * 0.5, 0.012, z * 2.31, 0.032, 0.025, i % 2 ? 0.12 : 0.22, steel);
  }
  for (let i = -4; i <= 4; i++) part(root, 0, 0.006, i * 0.5, 9.77, 0.008, 0.012, blue);
  for (const sign of [-1, 1]) {
    const end = part(root, 4.97 * sign, 0.125, 0, 0.18, 0.25, 5.23, steel, true);
    const rail = part(root, 0, 0.07, 2.53 * sign, 10.45, 0.14, 0.16, steel, true);
    level.body(end, { type: 'static', size: [0.18, 0.85, 5.23] });
    level.body(rail, { type: 'static', size: [10.45, 0.8, 0.16] });
    for (let i = -2; i <= 2; i++) {
      part(root, 5.25 * sign, 0.037, i * 0.9, 0.19, 0.08, 0.66, i === 0 ? gold : 0x476e9a);
      part(root, 2.06 * i, 0.148, 2.53 * sign, 1.9, 0.026, 0.036, 0x87b5ed);
    }
    for (const z of [-1, 1]) {
      part(root, 5.18 * sign, 0.11, 2.48 * z, 0.23, 0.28, 0.23, steel, true, true);
      part(root, 5.18 * sign, 0.265, 2.48 * z, 0.15, 0.037, 0.15, 0xfad797, false, true);
    }
  }
  if (mode === 2) {
    const panel = new T.Group();
    panel.position.set(0.46, 0.36, -1.5);
    panel.rotation.y = Math.PI / 4;
    level.add(panel);
    part(panel, 0, 0, 0, 0.3, 0.72, 2.25, 0x9b4464, true);
    part(panel, 0, 0.37, 0, 0.25, 0.03, 2.2, pink);
    for (let k = -2; k <= 2; k++) part(panel, 0, 0.4, 0.37 * k, 0.26, 0.035, 0.1, ink);
    level.body(panel, {
      type: 'static',
      size: [0.3, 0.72, 2.25],
      collisionYaw: panel.rotation.y,
      restitution: 1,
    });
    for (let i = 0; i < 8; i++)
      part(root, -0.45, 0.022, -0.99 + i * 0.35, 0.054, 0.015, 0.16, mint);
    for (let i = 0; i < 3; i++)
      part(
        root,
        -0.45,
        0.021 + 0.01 * i,
        2.06,
        0.58 - 0.19 * i,
        0.01,
        0.35 - 0.11 * i,
        i % 2 ? ink : gold,
        false,
        true,
      );
  } else {
    for (const side of [-1, 1]) part(root, 0, 0.018, side * 0.75, 9.55, 0.008, 0.024, 0x6285ad);
    if (mode === 1) {
      const gate = part(root, 0.3, 0.32, 0, 0.29, 0.64, 4.5, 0xb64c5b, true);
      level.body(gate, { type: 'static', size: [0.29, 0.64, 4.5], collisionMask: ~(1 << 31) });
      for (const i of [-1, 0, 1]) part(root, 0.3, 0.65, i * 1.5, 0.3, 0.03, 1.33, i ? pink : gold);
      for (let j = 0; j < 4; j++) part(root, 0.3, 0.68, -0.47 + j * 0.31, 0.31, 0.04, 0.1, ink);
    }
  }
  return (i: number, z: number) => {
    const color = colors[i]!;
    const carrier = new T.Group();
    root.add(carrier);
    carrier.position.set(-4, 0.35, z);
    part(carrier, 0, 0, 0, 0.69, 0.69, 0.69, color, true);
    part(carrier, 0, -0.13, 0, 0.704, 0.16, 0.704, ink);
    part(carrier, 0, 0.352, 0, 0.62, 0.016, 0.62, ink);
    part(carrier, 0, 0.37, 0, 0.24, 0.025, 0.24, color, false, true);
    part(carrier, 0, 0.39, 0, 0.14, 0.02, 0.14, ink, false, true);
    for (const dz of [-0.09, 0.09])
      part(carrier, 0, 0.41, dz, 0.22, 0.022, 0.048, color).rotation.y = Math.sign(dz) * 0.64;
    for (let i = 0; i < 3; i++) part(root, -4.61 + i * 0.14, 0.03, z, 0.045, 0.02, 0.38, color);
    const trail = part(root, -4, 0.023, z, 0.01, 0.022, 0.11, color);
    return { carrier, trail };
  };
}
