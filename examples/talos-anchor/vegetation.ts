import * as T from '@tide3d/three';
import { seeded } from './materials';

type Point = [number, number, number];

// Opaque triangles keep each blade, flower and branch visible in the depth pass.
function foliage(
  draw: (tri: (a: Point, b: Point, c: Point, base: number, tip: number) => void) => void,
) {
  const vertices: number[] = [],
    colors: number[] = [];
  draw((a, b, c, base, tip) => {
    vertices.push(...a, ...b, ...c);
    for (const tint of [base, base, tip]) colors.push(...new T.Color(tint).toArray());
  });
  const geo = new T.BufferGeometry();
  geo.setAttribute('position', new T.Float32BufferAttribute(vertices, 3));
  geo.setAttribute('color', new T.Float32BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  return geo;
}

export function buildMeadow(scene: T.Scene): void {
  const random = seeded(4702);
  const field = Float32Array.from({ length: 64 * 64 }, random);
  const sample = (i: number, j: number) => field[(i & 63) + (j & 63) * 64];
  const smooth = (v: number) => v * v * (3 - 2 * v);
  function noise(x: number, z: number) {
    const i = Math.floor(x),
      j = Math.floor(z);
    const u = smooth(x - i),
      v = smooth(z - j);
    const a = (1 - u) * sample(i, j) + u * sample(i + 1, j);
    const b = (1 - u) * sample(i, j + 1) + u * sample(i + 1, j + 1);
    return a + v * (b - a);
  }
  // Broad swaths of straw on ridges, cool sedge in hollows and a worn gravel verge.
  const edge = (x: number, z: number) => Math.max(Math.abs(x), Math.abs(z)) - 19;
  const straw = (x: number, z: number) =>
    0.7 * noise(x / 10, z / 5 + noise(x / 7, z / 9)) + 0.3 * noise(x / 3, z / 2);
  const turf = new T.Color(0x355346),
    hay = new T.Color(0xb4a456),
    gravel = new T.Color(0x706959);
  const positions: number[] = [],
    colors: number[] = [],
    uv: number[] = [],
    indices: number[] = [];
  // The grid has a square opening. Its one-metre pitch doubles beyond 25 m.
  const axis = Array.from(
    { length: 83 },
    (_, i) => i - 41 + Math.sign(i - 41) * Math.max(0, Math.abs(i - 41) - 25),
  );
  const n = axis.length;
  for (const z of axis)
    for (const x of axis) {
      const d = edge(x, z);
      const wave = noise(x / 12, z / 9) + 0.38 * noise(x / 4, z / 3);
      const rise = Math.min(1, Math.max(0, d / 16));
      const y = -0.07 + rise * (0.22 + 2.9 * wave * wave);
      const c = turf.clone().lerp(hay, smooth(straw(x, z)));
      c.lerp(gravel, Math.max(0, 1 - Math.max(0, d) / (1 + 2 * noise(x, z))));
      c.multiplyScalar((0.63 + 0.44 * wave) * (0.8 + 0.4 * random()));
      const k = positions.length / 3;
      positions.push(x, y, z);
      colors.push(c.r, c.g, c.b);
      uv.push(x / 8, z / 8);
      if (x < 57 && z < 57 && edge(x + 0.5, z + 0.5) > 0)
        indices.push(k, k + n, k + 1, k + 1, k + n, k + n + 1);
    }
  const ground = new T.BufferGeometry();
  ground.setAttribute('position', new T.Float32BufferAttribute(positions, 3));
  ground.setAttribute('color', new T.Float32BufferAttribute(colors, 3));
  ground.setAttribute('uv', new T.Float32BufferAttribute(uv, 2));
  ground.setIndex(indices);
  ground.computeVertexNormals();
  const grain = seeded(811);
  const pixels = new Uint8Array(256 * 256 * 4);
  for (let i = 0; i < 256 * 256; i++) {
    const v = 71 + 116 * grain() + 68 * noise((i % 256) / 8, Math.floor(i / 256) / 4);
    pixels.set([v, v, v, 255], i * 4);
  }
  const map = new T.DataTexture(pixels, 256, 256);
  map.wrapS = map.wrapT = T.RepeatWrapping;
  map.generateMipmaps = true;
  map.magFilter = T.LinearFilter;
  map.minFilter = T.LinearMipmapLinearFilter;
  map.needsUpdate = true;
  const meadow = new T.Mesh(
    ground,
    new T.MeshStandardMaterial({ vertexColors: true, map, roughness: 1 }),
  );
  meadow.receiveShadow = true;
  scene.add(meadow);

  // Interpolate the actual rendered triangle so even small stones stay grounded.
  const cell = (v: number) =>
    41 + Math.floor(v - (Math.sign(v) * Math.max(0, Math.abs(v) - 25)) / 2);
  function height(x: number, z: number) {
    const i = cell(x),
      j = cell(z);
    const u = (x - axis[i]) / (axis[i + 1] - axis[i]);
    const v = (z - axis[j]) / (axis[j + 1] - axis[j]);
    const y = (k: number) => positions[3 * (j * n + i + k) + 1];
    return u + v <= 1
      ? y(0) * (1 - u - v) + y(1) * u + y(n) * v
      : y(n + 1) * (u + v - 1) + y(1) * (1 - v) + y(n) * (1 - u);
  }

  const leaf = new T.MeshStandardMaterial({ vertexColors: true, side: T.DoubleSide, roughness: 1 });
  const pose = new T.Object3D();
  function patch(geo: T.BufferGeometry, capacity: number, material = leaf) {
    const mesh = new T.InstancedMesh(geo, material, capacity);
    mesh.count = 0;
    mesh.receiveShadow = true;
    scene.add(mesh);
    return (x: number, z: number, w: number, h: number, tint: T.Color, yaw?: number) => {
      if (mesh.count >= capacity || edge(x, z) < w) return;
      pose.position.set(x, height(x, z) - Math.min(h * 0.14, 0.025), z);
      pose.rotation.y = yaw ?? random() * Math.PI * 2;
      pose.scale.set(w, h, w);
      pose.updateMatrix();
      mesh.setMatrixAt(mesh.count, pose.matrix);
      mesh.setColorAt(mesh.count++, tint);
    };
  }
  const grass = patch(
    foliage((tri) => {
      for (let i = 0; i < 6; i++) {
        const a = i * 2.4,
          x = Math.cos(a),
          z = Math.sin(a);
        const r = 0.33 * random(),
          s = r + 0.26 * random();
        tri(
          [r * x - z * 0.052, 0, r * z + x * 0.052],
          [r * x + z * 0.052, 0, r * z - x * 0.052],
          [s * x + 0.15, 0.4 + 0.6 * random(), s * z],
          0x867848,
          0xfff6c4,
        );
      }
    }),
    3900,
  );
  // A second, finer mesh along the approach. Each folded ribbon narrows
  // through a knee, then bows in the prevailing wind towards its tip.
  const sedge = patch(
    foliage((tri) => {
      for (let i = 0; i < 10; i++) {
        const a = i * 2.4,
          x = Math.cos(a),
          z = Math.sin(a);
        const r = 0.27 * random(),
          w = 0.014 + 0.016 * random();
        const bend = 0.15 + 0.28 * random(),
          h = 0.53 + 0.47 * random();
        const foot = (d: number): Point => [r * x - z * d, -0.02, r * z + x * d];
        const m = r + bend * 0.22;
        const joint = (d: number): Point => [m * x - z * d + 0.035, h * 0.7, m * z + x * d];
        const tip: Point = [(r + bend) * x + 0.2, h, (r + bend) * z];
        const lo = joint(-w * 0.55),
          hi = joint(w * 0.55);
        tri(foot(-w), foot(w), hi, 0x716039, 0xd6d896);
        tri(hi, lo, foot(-w), 0xd6d896, 0x716039);
        tri(lo, hi, tip, 0xd6d896, i % 3 ? 0xf9f3a2 : 0xffd586);
      }
    }),
    630,
  );
  const flowers = patch(
    foliage((tri) => {
      for (const x of [-0.21, 0.21]) {
        const y = x > 0 ? 0.78 : 1;
        for (const [u, v] of [
          [0.024, 0],
          [0, 0.024],
        ]) {
          const a: Point = [x * 0.6 - u, 0, x - v],
            b: Point = [x * 0.6 + u, 0, x + v];
          const c: Point = [x - u, y, x - v],
            d: Point = [x + u, y, x + v];
          tri(a, b, d, 0x536833, 0xa4a343);
          tri(d, c, a, 0xa4a343, 0x536833);
        }
        const petal = (a: number): Point => [
          x + 0.125 * Math.cos(a),
          y + 0.048 + 0.057 * Math.sin(a),
          x + 0.11 * Math.sin(a),
        ];
        for (let i = 0; i < 7; i++) {
          const a = (i * 2 * Math.PI) / 7;
          tri(petal(a + 0.39), petal(a - 0.39), [x, y, x], 0xffdd27, 0xf86b01);
        }
      }
    }),
    160,
  );
  const stone = patch(
    new T.IcosahedronGeometry(1).scale(1, 1, 0.64),
    330,
    new T.MeshStandardMaterial({ roughness: 0.94 }),
  );
  const fir = patch(
    foliage((tri) => {
      for (let level = 0; level < 4; level++) {
        const r = 0.9 - level * 0.18,
          y = -0.04 + level * 0.21;
        const rim = (i: number): Point => {
          const a = (i * Math.PI) / 4 + level * 0.63;
          return [r * Math.sin(a), y + (i % 2) * 0.11, r * Math.cos(a)];
        };
        for (let i = 0; i < 8; i++)
          tri(rim(i), rim(i + 1), [0.08, y + 0.56 - 0.045 * level, 0], 0x716e69, 0xf6f8d5);
      }
    }),
    180,
  );

  // Wind-bent drifts cluster in the lee of stones. Leave irregular bare channels.
  const green = new T.Color(0x608e52),
    ochre = new T.Color(0xe5c867);
  const white = new T.Color(0xffffff);
  for (let i = 0; i < 90; i++) {
    const x = -18 + 21 * random();
    const z = 19.45 + 1.5 * noise(x * 0.4, 0.3) + random() * 3.2;
    const density = noise(x * 0.53, z * 0.68);
    const tint = green.clone().lerp(ochre, straw(x, z) * 0.78);
    const wind = (noise(x * 0.35, z * 0.58) - 0.5) * 2;
    for (let j = 0; j < 14 * density; j++) {
      const dx = (random() - 0.5) * 2.1,
        dz = random() - 0.5 + dx * 0.34;
      const w = 0.34 + 0.46 * random(),
        h = (0.15 + density * 0.56) * (0.52 + random() * 0.6);
      sedge(
        x + dx,
        z + dz,
        w,
        h,
        tint.clone().multiplyScalar(0.7 + random() * 0.6),
        wind + random() - 0.5,
      );
      if (j < 2 && density > 0.56) flowers(x + dx, z + dz, 0.36, h * 0.89 + 0.082, white);
    }
    for (let j = 0; j < 2; j++) {
      const w = 0.035 + 0.19 * random() ** 3;
      stone(
        x + random() - 0.5,
        19.12 + random() ** 1.6 * 3.8,
        w,
        w * (0.23 + 0.4 * random()),
        new T.Color(0x9c927f).multiplyScalar(0.32 + 0.58 * random()),
      );
    }
  }
  for (let i = 0; i < 500; i++) {
    const a = random() * Math.PI * 2;
    const r = (20 + random() ** 1.6 * 18) / Math.max(Math.abs(Math.cos(a)), Math.abs(Math.sin(a)));
    const x = r * Math.cos(a),
      z = r * Math.sin(a);
    if (x < 4 && x > -19 && z >= 19 && z < 25) continue;
    const density = noise(x * 0.22, z * 0.3);
    if (density < 0.37) {
      const w = 0.12 + random() ** 3 * 1.1;
      stone(
        x,
        z,
        w,
        w * (0.4 + random() * 0.67),
        new T.Color(0x74746c).multiplyScalar(0.45 + random()),
      );
    }
    if (density < 0.23) continue;
    const tint = green.clone().lerp(ochre, smooth(straw(x, z)));
    for (let j = 0; j < 19 * density; j++) {
      const dx = random() * 5 - 2.5,
        dz = random() * 2.8 - 1.4 + 0.26 * dx;
      const w = 0.43 + 0.75 * random();
      grass(
        x + dx,
        z + dz,
        w,
        (0.18 + 0.44 * density) * w,
        tint.clone().multiplyScalar(0.72 + random() * 0.53),
      );
      if (random() < 0.025) flowers(x + dx, z + dz, 0.46, 0.38 + random() * 0.37, white);
    }
  }
  for (let i = 0; i < 22; i++) {
    const a = random() * Math.PI * 2,
      r = 33 + 9 * random();
    for (let j = 0; j < 10; j++) {
      const h = 1.3 + random() ** 2 * 4.6;
      fir(
        r * Math.cos(a) + 9 * random() - 4.5,
        r * Math.sin(a) + 6 * random() - 3,
        h * (0.17 + 0.13 * random()),
        h,
        new T.Color(0x46715d).multiplyScalar(0.56 + random() * 0.65),
      );
    }
  }
}
