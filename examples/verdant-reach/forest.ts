import * as T from '@tide3d/three';
import { Batch, type Materials, random, tau } from './surfaces';

const size = 28;
function smooth(t: number) {
  const f = Math.max(0, Math.min(1, t));
  return f * f * (3 - 2 * f);
}
export function height(x: number, z: number) {
  const relief =
    Math.sin(0.32 * x - 0.16 * z) * 0.49 +
    Math.cos(0.43 * z + 0.11 * x) * 0.53 +
    Math.sin(0.14 * x + 0.17 * z) * 1.7;
  const valley = smooth(Math.max(Math.abs(x) - 3, Math.abs(z - 3) - 10) / 8);
  const basin = smooth(Math.max(Math.abs(x) - 3.3, Math.abs(z - 3) - 6) / 1.8);
  return -0.63 + basin * 0.89 + valley * (1 + relief);
}

// Seven folded, arching blades share one rosette. A closed silhouette avoids
// sorting artifacts from transparent vegetation and works in the shadow pass.
export function frond() {
  const p: number[] = [],
    index: number[] = [];
  const random01 = random(1341);
  for (let i = 0; i < 7; i++) {
    const a = (i * tau) / 7,
      u = Math.cos(a),
      v = Math.sin(a),
      r = 0.35 + 0.52 * random01(),
      y = 0.38 + random01() * 0.6;
    const k = p.length / 3;
    p.push(
      0,
      0,
      0,
      0.47 * u * r - 0.115 * v,
      y * 0.8,
      0.47 * v * r + 0.115 * u,
      0.53 * u * r,
      y * 0.87,
      0.53 * v * r,
      0.47 * u * r + 0.115 * v,
      y * 0.8,
      0.47 * v * r - 0.115 * u,
      r * u,
      y - 0.3 * r,
      r * v,
    );
    index.push(k, k + 1, k + 2, k + 2, k + 1, k + 4, k, k + 2, k + 3, k + 3, k + 2, k + 4);
  }
  const g = new T.BufferGeometry();
  g.setAttribute('position', new T.Float32BufferAttribute(p, 3));
  g.setIndex(index);
  g.computeVertexNormals();
  return g;
}

export function forest(scene: T.Scene, kit: Materials) {
  const plant = frond(),
    leafBall = new T.IcosahedronGeometry(1, 0);
  const live = new Map<string, T.Group>();
  const stats = (scene.userData.woodland = { loaded: 0, retired: 0, live: 0 });
  const flower = new T.MeshStandardMaterial({
    color: 0xffc267,
    emissive: 0xff651b,
    emissiveIntensity: 0.65,
  });
  const mold = new T.MeshStandardMaterial({
    map: kit.stone.map,
    roughnessMap: kit.stone.roughnessMap,
    normalMap: kit.stone.normalMap,
    color: 0x749343,
  });
  function grow(col: number, row: number) {
    const region = new T.Group();
    const x0 = size * col,
      z0 = size * row;
    const rnd = random(753 + Math.imul(col, 33583) + Math.imul(row, 3931));
    const sample = () => size * (rnd() - 0.5);
    const ground = new T.PlaneGeometry(size, size, 28, 28).rotateX(-Math.PI / 2);
    const { position, uv } = ground.attributes;
    for (let i = 0; i < position.count; i++) {
      const x = position.getX(i) + x0,
        z = position.getZ(i) + z0;
      position.setY(i, height(x, z));
      uv.setXY(i, x * 0.19, z * 0.19);
    }
    ground.computeVertexNormals();
    const floor = new T.Mesh(ground, mold);
    floor.position.set(x0, 0, z0);
    floor.receiveShadow = true;
    region.add(floor);
    const wood = new Batch(kit.trunk, kit.bark);
    const crowns = new Batch(leafBall, kit.leaves);
    const undergrowth = new Batch(plant, kit.leaves, false);
    const rocks = new Batch(kit.boulder, kit.stone);
    const blooms = new Batch(leafBall, flower, false);
    // Each trunk splits near the crown and spreads buttress roots around its foot.
    function tree(x: number, z: number, r: number, h: number) {
      const base = height(x, z) - 0.6;
      const color = rnd() < 0.5 ? 0x70543d : 0x65533a;
      const tilt = (rnd() - 0.5) * 0.15;
      wood.add(color, x, base + h / 2, z, r, h, r, 0, 0, tilt);
      for (let i = 0; i < 4; i++) {
        const a = rnd() * tau,
          s = Math.sin(a),
          c = Math.cos(a);
        wood.add(
          color,
          x + s * r,
          base + 0.12,
          z + c * r,
          r * 0.43,
          2.45 * r + 0.5,
          r * 0.56,
          -0.81,
          a,
        );
        const t = 0.57 + 0.32 * rnd(),
          len = r * 2 + 1.7 * rnd();
        const bx = x - tilt * h * t,
          bz = z;
        wood.add(
          color,
          bx + (s * len) / 2,
          base + h * t + len * 0.32,
          bz + (c * len) / 2,
          r * 0.39,
          len * 1.42,
          r * 0.39,
          0.99,
          a,
        );
        for (let j = 0; j < 3; j++) {
          const span = 0.8 + rnd() * 2.6;
          const leafColor = [0x375733, 0x3f762d, 0x698f32, 0x7c9b35, 0x335432][
            Math.floor(rnd() * 5)
          ];
          crowns.add(
            leafColor,
            bx + s * len + 2 * rnd() - 1,
            base + h * t + len * 0.65 + rnd(),
            bz + c * len + 2 * rnd() - 1,
            span,
            0.4 + span * 0.35,
            span * 0.94,
            0,
            rnd() * tau,
            0.22 * rnd(),
          );
        }
      }
    }
    for (let i = 0; i < 19; i++) {
      const x = x0 + sample(),
        z = z0 + sample();
      if ((Math.abs(x) < 7 && Math.abs(z) < 19) || (Math.abs(x) < 2.9 && z < -6 && z > -37))
        continue;
      tree(x, z, 0.28 + rnd() ** 2 * 0.72, 9 + rnd() * 15);
    }
    if (!col && !row) {
      tree(-6.4, 7, 1.06, 16);
      tree(6.8, 6.1, 0.94, 13);
      tree(-6.4, -5, 0.85, 18);
      tree(6.3, -4, 0.75, 15);
    }
    for (let i = 0; i < 92; i++) {
      const x = x0 + sample(),
        z = z0 + sample();
      if (Math.abs(x) < 3.2 && Math.abs(z) < 18) continue;
      const y = height(x, z),
        r = 0.13 + rnd() ** 2 * 0.87;
      rocks.add(0x758369, x, y, z, r, r * (0.4 + rnd()), r * 0.9, 0.3, rnd() * tau);
    }
    // Seed extra vegetation along the wet edge of the sanctuary.
    for (let i = 0; i < (!col && !row ? 540 : 118); i++) {
      const bank = !col && !row && i < 280;
      const x = bank ? (rnd() < 0.5 ? -1 : 1) * (3.8 + 3 * rnd()) : x0 + sample();
      const z = bank ? rnd() * 19 - 7 : z0 + sample();
      if (Math.abs(x) < 3.75 && Math.abs(z) < 15) continue;
      const y = height(x, z),
        r = 0.15 + 0.96 * rnd() ** 2;
      const green = [0x5a992d, 0x8fac39, 0x358244, 0x246e4e, 0x306a32][Math.floor(rnd() * 5)];
      undergrowth.add(green, x, y - 0.06, z, r, r * 1.2, r, 0.05, rnd() * tau);
      if (i % 4 === 0) blooms.add(0xffc774, x, y + r * 0.65, z, 0.08, 0.15, 0.08, 0.18, 0.14, 0.26);
    }
    for (const batch of [wood, crowns, undergrowth, rocks, blooms]) batch.attach(region);
    scene.add(region);
    stats.loaded++;
    return region;
  }
  let previousX = NaN,
    previousZ = NaN;
  return (x: number, z: number) => {
    const col = Math.floor(x / size + 0.5),
      row = Math.floor(z / size + 0.5);
    if (col === previousX && row === previousZ) return;
    previousX = col;
    previousZ = row;
    const needed = new Set<string>();
    for (let i = col - 1; i <= col + 1; i++)
      for (let j = row - 1; j <= row + 1; j++) {
        const id = i + ',' + j;
        needed.add(id);
        if (!live.has(id)) live.set(id, grow(i, j));
      }
    for (const [id, chunk] of live)
      if (!needed.has(id)) {
        scene.remove(chunk);
        for (const child of chunk.children) {
          if (child instanceof T.InstancedMesh) child.dispose();
          else if (child instanceof T.Mesh) child.geometry.dispose();
        }
        live.delete(id);
        stats.retired++;
      }
    stats.live = live.size;
  };
}
