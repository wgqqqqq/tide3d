import * as T from '@tide3d/three';
import { Batch, type Materials, random, tau } from './surfaces';
import { frond } from './forest';

// Eroded edges catch the low sun on each masonry course.
function dressedStone() {
  const g = new T.BoxGeometry(1, 1, 1, 3, 3, 3),
    p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i),
      y = p.getY(i),
      z = p.getZ(i);
    const k =
      1 -
      Math.max(0, Math.hypot(x, y, z) - 0.68) * 0.43 +
      0.022 * Math.sin(19 * x + 71 * y + 57 * z);
    p.setXYZ(i, x * k, y * k, z * k);
  }
  g.computeVertexNormals();
  return g;
}
export function sanctuary(scene: T.Scene, kit: Materials) {
  const r = random(8183);
  const block = dressedStone(),
    slab = new Batch(block, kit.stone);
  const drum = new Batch(kit.trunk, kit.stone);
  const gold = new Batch(block, kit.bronze),
    runes = new Batch(block, kit.jade, false);
  const flames = new Batch(new T.SphereGeometry(0.5, 12, 8), kit.gold, false);
  const plant = new Batch(frond(), kit.leaves);
  const moss = new Batch(kit.boulder, kit.leaves);
  const vines = new Batch(kit.trunk, kit.leaves, false);
  const dark = 0x415453,
    pale = 0xb3ae8c,
    worn = 0x858777,
    fern = 0x4a792b,
    ivory = 0xffffff;
  function overgrowth(x: number, y: number, z: number, width: number, count: number) {
    for (let i = 0; i < count; i++) {
      const s = 0.12 + r() * 0.29;
      const cx = x + width * (r() - 0.5),
        cz = z + r() * 0.42 - 0.24;
      moss.add(r() < 0.5 ? 0x719235 : fern, cx, y, cz, s, s * 0.69, s, r(), r(), r());
      if (i % 3 === 0) plant.add(fern, cx, y, cz, s, s * 1.6, s, 0, r() * tau);
      if (i % 5 === 0) {
        const len = 0.36 + r() * 2.46;
        vines.add(fern, cx, y - len / 2, cz, 0.023, len, 0.023);
        for (let j = 0; j < len * 6; j++) {
          const side = j % 2 === 0 ? -1 : 1;
          moss.add(
            fern,
            cx + side * 0.042,
            y - j / 6,
            cz,
            0.075,
            0.16,
            0.046,
            0.15,
            0,
            side * 0.54,
          );
        }
      }
    }
  }
  // A sunken causeway leads to a broken terrace above the reflecting pool.
  for (let i = 0; i < 23; i++) {
    const z = 12.4 - i * 0.92,
      y = 0.32 + Math.min(1, Math.max(0, (2 - z) / 4)) * 0.88;
    for (let s of [-1, 1]) {
      const w = 1.22 + r() * 0.21;
      slab.add(
        r() < 0.63 ? 0xa6a38f : worn,
        s * (0.66 + 0.03 * r()),
        y - 0.25,
        z,
        w,
        0.51,
        0.91,
        0.018 * r(),
        0.055 * r(),
        s * 0.034 * r(),
      );
      if (i % 2 === 0) slab.add(dark, s * 1.36, y - 0.62, z, 0.23, 1.1, 1.79);
      if (i % 3 === 0) plant.add(0x7a9f39, s * 1.36, y - 0.055, z, 0.33, 0.48, 0.36, 0, r() * tau);
    }
  }
  for (let i = 0; i < 4; i++) {
    const radius = 6.75 - i * 0.5;
    slab.add(i % 2 ? worn : dark, 0, i * 0.42 - 0.33, -5, radius * 2, 0.48, radius * 1.03);
  }
  // Towers in diminishing pairs, individual capitals and hanging roots.
  for (const side of [-1, 1]) {
    for (let i = 0; i < 5; i++) {
      const x = side * (i === 0 ? 5.35 : 6.7 + i * 0.9),
        z = -4.6 - i * 4.5;
      const n = i === 0 ? (side === 1 ? 8 : 6) : Math.floor(3 + r() * 8);
      for (let j = 0; j < n; j++) {
        const b = 1.64 - j * 0.046;
        slab.add(j % 2 ? pale : worn, x, j + 1.3, z, b, 1.02, b, 0, r() * 0.15);
      }
      for (const [k, w] of [1.7, 1.96, 1.66, 2.12].entries())
        slab.add(k % 2 ? worn : dark, x, n + 0.85 + 0.17 * k, z, w, 0.2, w);
      gold.add(ivory, x, n + 0.85, z, 1.84, 0.07, 1.84);
      overgrowth(x, n + 1.46, z + 0.99, 2.1, 27);
      for (let j = 0; j < 4; j++) {
        const y = n - j * 0.46;
        runes.add(ivory, x, y, z + 0.82, 0.27, 0.27, 0.09, 0, 0, Math.PI / 4);
      }
    }
    for (let i = 0; i < 3; i++) {
      const x = side * (2 + i * 0.19),
        z = 7.2 - i * 4.25,
        y = 0.62 + i * 0.22;
      drum.add(worn, x, y - 0.86, z, 0.59, 2, 0.59);
      for (let j = 0; j < 3; j++) {
        const a = 0.76 - j * 0.12;
        slab.add(j === 1 ? dark : pale, x, y + 0.13 * j, z, a, 0.19, a);
      }
      gold.add(ivory, x, y + 0.42, z, 0.53, 0.115, 0.53);
      flames.add(ivory, x, y + 0.7, z, 0.31, 0.59, 0.31);
      for (let j = 0; j < 4; j++) {
        const u = (j * tau) / 4;
        gold.add(
          ivory,
          x + 0.19 * Math.cos(u),
          y + 0.67,
          z + 0.19 * Math.sin(u),
          0.052,
          0.57,
          0.052,
        );
      }
      gold.add(ivory, x, y + 1, z, 0.52, 0.09, 0.52, 0, 0.78);
      gold.add(ivory, x, y + 1.1, z, 0.2, 0.15, 0.2, 0, 0.78);
      if (i === 0) {
        const light = new T.PointLight(0xff893c, 18, 5, 2);
        light.position.set(x, y + 0.7, z);
        scene.add(light);
      }
    }
  }
  // Radial voussoirs, engraved bronze bands and alternating turquoise inlay.
  const y0 = 4.44,
    z0 = -4;
  for (let j = 0; j < 32; j++) {
    const angle = (j * tau) / 32,
      u = Math.cos(angle),
      v = Math.sin(angle);
    const x = u * 3.51,
      y = y0 + v * 3.51;
    const key = j % 4 === 0;
    slab.add(key ? pale : worn, x, y, z0, key ? 1.33 : 1.06, 0.72, key ? 1.63 : 1.26, 0, 0, angle);
    if (key) slab.add(dark, x, y, z0 + 0.14, 0.98, 0.59, 1.47, 0, 0, angle);
    gold.add(ivory, x, y, z0 + (key ? 0.9 : 0.66), 0.44, 0.44, 0.07, 0, 0, angle + Math.PI / 4);
    runes.add(ivory, x, y, z0 + (key ? 0.95 : 0.71), 0.26, 0.26, 0.06, 0, 0, angle + Math.PI / 4);
    if (!key)
      for (const offset of [-0.33, 0.33]) {
        gold.add(ivory, x + offset * u, y + offset * v, z0 + 0.64, 0.063, 0.64, 0.08, 0, 0, angle);
      }
    if (v > 0.1 && j % 4 !== 0) overgrowth(x + u * 0.5, y + v * 0.48, z0 + 0.65, 0.51, 6);
  }
  for (const radius of [2.98, 2.87, 2.67]) {
    const rim = new T.Mesh(
      new T.TorusGeometry(radius, 0.043, 8, 100),
      radius === 2.87 ? kit.jade : kit.bronze,
    );
    rim.position.set(0, y0, z0 + 0.19);
    scene.add(rim);
  }
  const clock = new T.Group();
  clock.position.set(0, y0, z0 + 0.3);
  const ticks = new Batch(block, kit.bronze),
    hands = new Batch(block, kit.jade, false);
  for (let j = 0; j < 36; j++) {
    const a = (j * tau) / 36,
      x = Math.cos(a),
      y = Math.sin(a);
    ticks.add(ivory, 2.4 * x, 2.4 * y, 0, j % 3 === 0 ? 0.54 : 0.19, 0.071, 0.09, 0, 0, a);
    if (j % 3 === 0)
      hands.add(ivory, 2.03 * x, 2.03 * y, 0, 0.11, 0.11, 0.065, 0, 0, a + Math.PI / 4);
  }
  ticks.attach(clock);
  hands.attach(clock);
  scene.add(clock);
  const shard = new T.Mesh(new T.OctahedronGeometry(0.6), kit.jade);
  shard.position.set(0, y0, z0 + 0.24);
  shard.scale.y = 1.8;
  shard.castShadow = true;
  scene.add(shard);
  const collar = new T.Mesh(new T.TorusGeometry(1.18, 0.085, 8, 56), kit.bronze);
  collar.position.copy(shard.position);
  collar.castShadow = true;
  scene.add(collar);
  const aura = new T.PointLight(0x52ffc3, 74, 7, 2);
  aura.position.set(0, 4, -2.98);
  scene.add(aura);
  // A close branch canopy frames the distant dial. A second, smaller
  // line of vegetation follows the stream behind the opening.
  const limbs = new Batch(kit.trunk, kit.bark);
  for (const side of [-1, 1]) {
    for (let j = 0; j < 4; j++) {
      const cx = side * (5.6 - j * 0.88),
        cy = 5.68 + j * 0.47,
        cz = 6.1 + j * 0.14;
      limbs.add(0x584c37, cx, cy, cz, 0.49 - j * 0.09, 1.66, 0.42 - j * 0.07, 0.05, 0, side * 1.08);
      overgrowth(cx, cy + 0.04, cz + 0.2, 1.37, 12);
      for (let k = 0; k < 9; k++)
        plant.add(
          0x6f992b,
          cx + r() * 1.2 - 0.6,
          cy + r() * 0.48,
          cz + r(),
          1,
          1.3,
          0.96,
          Math.PI * 0.6,
          r() * tau,
          0,
        );
    }
    for (let i = 0; i < 22; i++) {
      const x = side * (3.5 + r() * 5),
        z = -11 - 6 * r(),
        s = 0.3 + r() * 1.6;
      moss.add(fern, x, s - 0.2, z, s * 1.33, s, s);
      plant.add(0x9bb02b, x, 1.6 * s - 0.2, z, s, s * 2, s);
    }
  }
  for (const batch of [slab, drum, gold, flames, plant, moss, vines, runes, limbs])
    batch.attach(scene);
  const motes = new Batch(new T.IcosahedronGeometry(1, 0), kit.gold, false);
  for (let i = 0; i < 135; i++) {
    const size = 0.008 + 0.018 * r();
    motes.add(ivory, (r() - 0.5) * 16, r() ** 2 * 6 + 0.61, 13 * r() - 4, size, size, size);
  }
  const air = new T.Group();
  motes.attach(air);
  scene.add(air);
  return (time: number, aperture: number) => {
    clock.rotation.z = time * 0.12 + aperture * Math.PI;
    collar.position.y = y0 + 1.4 * aperture;
    aura.position.y = 4 + 1.4 * aperture;
    shard.position.y = collar.position.y + Math.sin(1.7 * time) * 0.21;
    shard.rotation.y = time * 0.73;
    collar.rotation.y = 0.3 + 0.66 * Math.sin(time * 0.81);
    collar.rotation.z = time * 0.4;
    aura.intensity = 76 + 13 * Math.sin(time * 2.1);
    air.position.set(
      0.57 * Math.sin(time * 0.42),
      0.38 * Math.sin(time * 0.88),
      0.33 * Math.cos(time * 0.54),
    );
  };
}
