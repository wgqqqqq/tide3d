// The island kit uses ordinary three.js meshes. Identical props can share
// geometry/materials without any code for the underlying render batches.
import * as T from '@tide3d/three';
import { Atmosphere, StaticScatter, type Game, type Level } from '@tide3d/engine';

const cube = new T.BoxGeometry();
const rock = new T.IcosahedronGeometry(1, 0);
const orb = new T.IcosahedronGeometry(1, 1);
const gem = new T.OctahedronGeometry(0.68);
const disc = new T.CylinderGeometry(1, 1, 1, 16);
const rim = new T.CylinderGeometry(1, 0.88, 1, 12);
const taper = new T.CylinderGeometry(0.72, 1, 1, 12);
const cone = new T.CylinderGeometry(0.01, 1, 1, 9);
const loop = new T.TorusGeometry(1, 0.065, 5, 24);
// A single shared set of map silhouettes. The near camera uses the original
// prefabs. Trunks and branches keep their geometry at both scales.
const distantTrees = new Map<T.BufferGeometry, T.BufferGeometry>([
  [disc, new T.CylinderGeometry(1, 1, 1, 8)],
  [cone, new T.CylinderGeometry(0.01, 1, 1, 6)],
  [orb, new T.IcosahedronGeometry(1.1, 0)],
]);
const paint = new Map<number, T.MeshStandardMaterial>();
const ink = 0x283755,
  cream = 0xfff3cd,
  coral = 0xf45038,
  lemon = 0xffc045,
  wood = 0x92503d,
  mint = 0x27b898;
function add(
  parent: T.Object3D | StaticScatter,
  color: number,
  x: number,
  y: number,
  z: number,
  w: number,
  h: number,
  d: number,
  geo: T.BufferGeometry = cube,
) {
  if (!paint.has(color))
    paint.set(color, new T.MeshStandardMaterial({ color, roughness: 1, flatShading: true }));
  const m = new T.Mesh(geo, paint.get(color)!);
  m.castShadow = y >= 0 && h >= 0.08;
  m.position.set(x, y, z);
  m.scale.set(w, h, d);
  parent.add(m);
  return m;
}
function group(root: T.Object3D, x: number, y: number, z: number) {
  const node = new T.Group();
  node.position.set(x, y, z);
  root.add(node);
  return node;
}
function pine() {
  const g = new T.Group();
  add(g, wood, 0, 0.56, 0, 0.24, 1, 0.24);
  for (let k = 0; k < 3; k++)
    add(
      g,
      [0x0a735b, 0x19976a, 0x55be70][k],
      0,
      1.07 + k * 0.55,
      0,
      0.86 - k * 0.15,
      1.34,
      0.86 - k * 0.15,
      cone,
    );
  return g;
}
function blossom() {
  const g = new T.Group();
  add(g, wood, 0, 0.83, 0, 0.27, 1.64, 0.27);
  for (const i of [-1, 1]) {
    add(g, wood, i * 0.35, 1.3, 0, 0.17, 1.2, 0.17).rotation.z = -i * 0.7;
    add(g, i < 0 ? 0xf57689 : 0xff9993, i * 0.54, 1.96, i * 0.12, 0.96, 0.91, 1, orb);
  }
  add(g, 0xffb6a2, 0, 2.55, 0, 1.02, 0.94, 1, orb);
  return g;
}
function cottage(
  p: T.Object3D,
  x: number,
  z: number,
  c: number,
  angle: number,
  lamp: T.MeshStandardMaterial,
) {
  const g = group(p, x, 0, z);
  g.rotation.y = angle;
  add(g, cream, 0, 0.77, 0, 2.24, 1.48, 1.65);
  for (const i of [-1, 1]) {
    add(g, c, 0, 1.73, i * 0.56, 2.7, 0.21, 1.54).rotation.x = i * 0.63;
    add(g, ink, 0.65 * i, 0.86, 0.85, 0.48, 0.58, 0.09);
    add(g, 0xffd978, 0.65 * i, 0.86, 0.91, 0.31, 0.41, 0.05).material = lamp;
    add(g, 0x814737, i * 1.07, 0.74, 0.87, 0.1, 1.42, 0.12);
  }
  add(g, wood, 0, 0.54, 0.85, 0.52, 1.08, 0.1);
  add(g, 0xb36851, 0.73, 2.24, -0.24, 0.32, 1.02, 0.36);
  add(g, cream, 0.73, 2.77, -0.24, 0.42, 0.14, 0.46);
  add(g, cream, 0, 1.51, 0, 2.2, 1.02, 1.02).rotation.x = Math.PI / 4;
}
function sailboat(p: T.Object3D, x: number, z: number, angle: number) {
  const g = group(p, x, -0.55, z);
  g.rotation.y = angle;
  add(g, 0x137aa0, 0, -0.123, 0, 1.9, 0.07, 0.8, disc);
  add(g, wood, 0, 0.03, 0, 1.5, 0.5, 0.58, rim);
  add(g, cream, 0, 0.28, 0, 1.55, 0.09, 0.6, disc);
  add(g, wood, -0.04, 1.48, 0, 0.07, 2.75, 0.07);
  for (let i = 0; i < 2; i++) {
    const geo = new T.BufferGeometry();
    const side = i ? 1 : -1;
    geo.setAttribute(
      'position',
      new T.Float32BufferAttribute(
        [side * 0.09, 0.67, 0, side * (i ? 1.18 : 1.04), 0.67, 0, side * 0.09, i ? 2.63 : 2.26, 0],
        3,
      ),
    );
    geo.setIndex(i ? [0, 1, 2] : [0, 2, 1]);
    geo.computeVertexNormals();
    add(g, i ? cream : coral, 0, 0, 0, 1, 1, 1, geo);
  }
  return g;
}
function bridge(p: T.Object3D, x: number, z: number, angle: number, lamp: T.MeshStandardMaterial) {
  const g = group(p, x, 0, z);
  g.rotation.y = angle;
  add(g, wood, 0, -0.28, 0, 3, 0.42, 6.05);
  for (let i = 0; i < 14; i++) {
    add(g, [0xe69c5d, 0xf8ba6c, 0xe9a25a][i % 3], 0, -0.046, i * 0.43 - 2.8, 3.06, 0.115, 0.397);
  }
  for (const side of [-1, 1]) {
    add(g, wood, side * 1.46, 0.62, 0, 0.1, 0.13, 5.72);
    for (let i = -2; i <= 2; i++) {
      add(g, 0x8c4b39, side * 1.47, 0.1, i * 1.4, 0.2, 1.53, 0.2);
      if (i % 2 === 0) {
        add(g, cream, side * 1.47, 0.92, i * 1.4, 0.23, 0.35, 0.23).material = lamp;
        add(g, ink, side * 1.47, 1.15, i * 1.4, 0.23, 0.2, 0.23, cone);
      } else add(g, cream, side * 1.47, 0.79, i * 1.4, 0.23, 0.17, 0.23);
    }
  }
}
function tower(p: T.Object3D) {
  const g = group(p, 0, 0, -17.25);
  add(g, ink, 0, 0.31, 0, 1.57, 0.62, 1.57, taper);
  for (let i = 0; i < 5; i++) {
    const r = 1.29 - i * 0.086;
    add(g, i % 2 ? coral : cream, 0, 1.02 + i * 0.83, 0, r, 0.84, r, disc);
    if (i % 2 === 0) add(g, ink, 0, 1.02 + i * 0.83, r, 0.33, 0.52, 0.09);
  }
  add(g, ink, 0, 4.85, 0, 1.38, 0.26, 1.38, disc);
  add(g, lemon, 0, 5.56, 0, 0.74, 1.24, 0.74, disc);
  for (let k = 0; k < 8; k++)
    add(
      g,
      ink,
      0.79 * Math.cos((k * Math.PI) / 4),
      5.58,
      0.79 * Math.sin((k * Math.PI) / 4),
      0.095,
      1.26,
      0.095,
    );
  add(g, coral, 0, 6.68, 0, 1.24, 1.21, 1.24, cone);
  add(g, ink, 0, 7.38, 0, 0.075, 1.02, 0.075);
  add(g, lemon, 0.38, 7.73, 0, 0.8, 0.39, 0.05);
  const rays = group(g, 0, 5.62, 0);
  for (let i = 0; i < 12; i++) {
    const beam = group(rays, 0, 0, 0);
    beam.rotation.y = (i * Math.PI) / 6;
    add(beam, 0xffeb7d, 1.6, 0, 0, 1.04, 0.14, 0.14);
  }
  return rays;
}
function mill(p: T.Object3D) {
  const g = group(p, 16.7, 0, -2.87);
  add(g, cream, 0, 1.47, 0, 1, 2.94, 1, taper);
  add(g, coral, 0, 3.38, 0, 1.17, 1.51, 1.17, cone);
  const rotor = group(g, 0, 2.63, 1.06);
  for (let i = 0; i < 4; i++) {
    const s = group(rotor, 0, 0, 0);
    s.rotation.z = (i * Math.PI) / 2;
    add(s, wood, 0, 0.95, 0, 0.1, 1.9, 0.12);
    add(s, cream, 0.22, 1.26, 0, 0.4, 1.34, 0.09);
    add(s, coral, 0.21, 1.87, 0, 0.47, 0.18, 0.14);
  }
  add(rotor, lemon, 0, 0, 0.12, 0.24, 0.24, 0.2, orb);
  return rotor;
}
export function scenery(game: Game<'levels'>, level: Level) {
  const root = level.root;
  // Group the decoration by island. Keep the trees separate for live LOD,
  // and the tide, boats, gates and other animated objects free to move.
  const scatter = level.own(new StaticScatter(root, { cellSize: 15 }));
  const atmosphere = level.own(
    new Atmosphere(root, {
      center: [0, -0.72, -5],
      size: [58, 8, 44],
      rain: 480,
      shadows: true,
      seed: 131,
    }),
  );
  const lamp = level.own(
    new T.MeshStandardMaterial({ color: 0xffd978, emissive: 0xffb040, roughness: 1 }),
  );
  let seed = 284;
  const rnd = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  add(root, 0x168fc5, 0, -0.84, 0, 180, 0.22, 150);
  const waves = group(root, 0, 0, 0);
  for (let i = 0; i < 380; i++) {
    const x = rnd() * 68 - 34,
      z = rnd() * 49 - 31;
    add(
      waves,
      i % 6 ? 0x55c7d5 : 0xb0f1e7,
      x,
      -0.72,
      z,
      0.27 + rnd() * 1.19,
      0.025,
      0.055 + rnd() * 0.11,
    );
    if (i % 6 === 0) add(waves, 0x69d3e4, x - 0.4, -0.72, z + 0.22, 0.47, 0.026, 0.07);
  }
  const forest = game.assets.prefab('isle.pine', pine);
  const flowers = game.assets.prefab('isle.blossom', blossom);
  const isles = [
    [0, 0, 6.15, 0x9cd555],
    [-15, 0, 5.8, 0xafe255],
    [15, 0, 5.8, 0xe0ce51],
    [0, -16, 5.8, 0x78c064],
  ];
  for (const [x, z, r, color] of isles) {
    const land = group(root, x, 0, z);
    for (const [radius, y, h, c] of [
      [r + 1.99, -0.724, 0.03, 0x1ebac8],
      [r + 1.2, -0.7, 0.045, 0x53d9cc],
      [r + 0.74, -0.66, 0.056, 0xc5f8dd],
      [r + 0.55, -0.51, 0.42, 0xffd484],
      [r, -0.27, 0.41, 0xc18d53],
      [r - 0.08, -0.073, 0.14, color],
    ]) {
      add(land, c, 0, y, 0, radius, h, radius, disc).receiveShadow = true;
    }
    for (let i = 0; i < 18; i++) {
      const a = i * 0.35 + 0.17,
        dx = Math.cos(a),
        dz = Math.sin(a);
      if (Math.abs(dx) < 0.33 || Math.abs(dz) < 0.33) continue;
      const b = 0.16 + rnd() * 0.47;
      add(scatter, 0x6e8a88, x + dx * (r + 0.25), -0.28, z + dz * (r + 0.25), b, b * 0.92, b, rock);
      if (i % 3 === 0)
        add(scatter, 0xf9e8ba, x + dx * r, -0.23, z + dz * r, 0.29, 0.46, 0.29, rock);
    }
    for (let i = 0; i < 24; i++) {
      const a = rnd() * Math.PI * 2,
        d = 1.7 + rnd() * 3.5,
        px = d * Math.sin(a),
        pz = d * Math.cos(a);
      if (Math.abs(px) < 1.42 || Math.abs(pz) < 1.36) continue;
      if (x < 0 && Math.abs(px) < 3.7 && pz > -1.5 && pz < 2.6) continue;
      const fx = x + px,
        fz = z + pz;
      for (const s of [-1, 1])
        add(scatter, 0x389f55, fx + 0.2 + s * 0.23, 0.14, fz, 0.096, 0.39, 0.1, cone).rotation.z =
          -s * 0.46;
      for (let j = 0; j < 3; j++)
        add(
          scatter,
          [cream, lemon, coral][j],
          fx + j * 0.15,
          0.13 + 0.08 * (j % 2),
          fz + Math.sin(i * j) * 0.23,
          0.102,
          0.116,
          0.102,
          orb,
        );
    }
  }
  // Stepping stones mark the two free routes, and the causeway to the north.
  for (let i = -31; i <= 31; i++) {
    const n = Math.abs(i);
    if (n > 9 && n < 21) continue;
    add(
      scatter,
      n % 3 ? 0xe4c489 : 0xf8db9a,
      i * 0.5,
      0.009,
      0.12 * Math.sin(i * 4),
      0.43,
      0.029,
      0.57 + rnd() * 0.25,
      disc,
    );
  }
  for (let i = 2; i <= 27; i++) {
    if (i > 10 && i < 22) continue;
    add(
      scatter,
      i % 3 ? 0xe4c489 : 0xf8db9a,
      0.09 * Math.sin(i),
      0.011,
      -i * 0.5,
      0.67,
      0.029,
      0.4,
      disc,
    );
  }
  bridge(root, -7.5, 0, Math.PI / 2, lamp);
  bridge(root, 7.5, 0, Math.PI / 2, lamp);
  bridge(root, 0, -8, 0, lamp);
  const trees = [
    [-4, -3],
    [-2.9, -4.2],
    [3.4, -3.6],
    [4.44, -2.24],
    [-4.2, 2.2],
    [-13.94, 4.12],
    [2.6, 4.36],
    [-18, -2.85],
    [-17.1, -3.86],
    [-19.36, -1.63],
    [-12, 3.54],
    [-11.05, 2],
    [-13.4, -4.1],
    [-12.27, -3.12],
    [11.4, -2.5],
    [12.8, -3.81],
    [18.77, -2.16],
    [18.92, -1.15],
    [12.2, 3.4],
    [16.8, 4],
    [-4.34, -16.7],
    [-3.08, -18.48],
    [3.27, -19],
    [4.35, -17.47],
    [3.98, -14.63],
    [-2.8, -13.18],
  ];
  for (const [x, z] of trees) {
    const t = (x < -10 ? flowers : forest).spawn(level);
    t.position.set(x, 0, z);
    t.scale.setScalar(0.68 + rnd() * 0.51);
    level.detail.add(t, distantTrees, { size: 3, below: 0.12 });
  }
  cottage(root, -2.65, -2.4, coral, 0.25, lamp);
  cottage(root, 2.85, -2, 0x178bad, -0.42, lamp);
  cottage(root, -15.1, -3.48, 0xe14f67, 0.1, lamp);
  cottage(root, 3.13, -16.22, lemon, -0.27, lamp);
  for (let i = 0; i < 4; i++)
    for (let j = 0; j < 7; j++) {
      const x = 13.6 + 0.38 * j,
        z = 2.1 + i * 0.49;
      const h = 0.5 + rnd() * 0.33;
      add(scatter, 0xffab24, x, h / 2, z, 0.21, h, 0.2, cone);
      add(scatter, 0xffe688, x + 0.052, h - 0.04, z, 0.09, 0.17, 0.09, rock).rotation.z = -0.38;
    }
  scatter.build();
  const boats = [
    sailboat(root, -8, -6, -0.46),
    sailboat(root, 7, 5, 0.33),
    sailboat(root, 9, -12, -0.51),
    sailboat(root, -12, 7, 0.25),
  ];
  const windmill = mill(root);
  const rays = tower(root);
  const gulls = group(root, 0, 0, 0);
  for (let k = 0; k < 5; k++)
    for (const sign of [-1, 1]) {
      add(
        gulls,
        cream,
        sign * 0.21 + k * 1.3,
        3.7 + k * 0.33,
        -6 - Math.sin(k) * 2,
        0.49,
        0.075,
        0.19,
      ).rotation.z = sign * 0.42;
    }
  return {
    scatter,
    atmosphere,
    forest,
    flowers,
    rays,
    animate(t: number, lit: boolean, hour = 12, weather: 'clear' | 'storm' = 'clear') {
      const { daylight } = atmosphere.update(t, hour, weather).snapshot();
      const windy = weather === 'storm';
      lamp.emissiveIntensity = windy ? 0.87 : 0.95 * (1 - daylight);
      gulls.visible = !windy;
      waves.position.x = (windy ? 0.58 : 0.21) * Math.sin(t * 0.8);
      waves.position.z = (windy ? 0.34 : 0.11) * Math.sin(t);
      windmill.rotation.z = t * 0.83 + 0.38;
      boats.forEach((b, i) => (b.rotation.z = Math.sin(t * 1.5 + i) * (windy ? 0.16 : 0.073)));
      rays.visible = lit;
      rays.rotation.y = t * 0.78;
      rays.scale.setScalar(1.1 + 0.15 * Math.sin(t * 4));
      gulls.position.x = -4 + Math.sin(t * 0.26) * 12;
      gulls.position.z = -3 + Math.cos(t * 0.26) * 5;
    },
  };
}

export function traveller(courier = false) {
  const g = new T.Group();
  const skin = courier ? 0x49e2ca : 0xffba79,
    coat = courier ? 0x057b9e : coral;
  const unit = group(g, 0, 0, 0);
  add(unit, coat, 0, 0.61, 0, 0.46, 0.52, 0.37, taper);
  for (const s of [-1, 1]) {
    add(unit, ink, s * 0.19, 0.22, 0, 0.25, 0.3, 0.31, orb);
    add(unit, skin, s * 0.41, 0.53, 0.05, 0.13, 0.15, 0.14, orb);
  }
  add(unit, lemon, 0, 0.83, 0, 0.39, 0.12, 0.39, disc);
  add(unit, wood, 0, 0.67, -0.35, 0.53, 0.57, 0.29);
  add(unit, lemon, 0, 0.72, -0.51, 0.48, 0.09, 0.07);
  add(unit, skin, 0, 1.13, 0, 0.51, 0.46, 0.45, orb);
  for (const s of [-1, 1]) add(unit, ink, s * 0.154, 1.09, 0.42, 0.055, 0.081, 0.058, orb);
  add(unit, courier ? cream : lemon, 0, 1.38, 0, 0.61, 0.087, 0.58, disc);
  add(unit, coat, 0, 1.49, 0, 0.46, 0.27, 0.433, taper);
  add(unit, cream, 0, 1.65, 0, 0.12, 0.13, 0.12, orb);
  return { node: g, unit };
}
export function windSeal(root: T.Object3D, x: number, tint: number) {
  const node = group(root, x, 0, 0);
  add(node, ink, 0, 0.153, 0, 0.98, 0.31, 0.98, disc);
  add(node, cream, 0, 0.32, 0, 0.89, 0.11, 0.89, disc);
  const jewel = group(node, 0, 1.6, 0);
  add(jewel, tint, 0, 0, 0, 0.87, 1.46, 0.87, gem);
  add(jewel, lemon, 0, 0, 0, 1.07, 1.07, 1.07, loop);
  for (let k = 0; k < 4; k++)
    add(
      jewel,
      cream,
      1.06 * Math.cos(k * 1.57),
      1.06 * Math.sin(k * 1.57),
      0,
      0.18,
      0.18,
      0.18,
      gem,
    );
  return { node, jewel };
}
export function gate(root: T.Object3D) {
  const frame = group(root, 0, 0, -7);
  for (const x of [-1.65, 1.65]) {
    add(frame, coral, x, 1.49, 0, 0.39, 3, 0.48);
    add(frame, ink, x, 0.33, 0, 0.57, 0.67, 0.66);
    add(frame, lemon, x, 2.77, 0, 0.45, 0.23, 0.58);
    add(frame, lemon, x, 2.02, 0.37, 0.28, 0.47, 0.29, orb);
  }
  add(frame, coral, 0, 3, 0, 4.68, 0.29, 0.55);
  add(frame, ink, 0, 3.28, 0, 5.08, 0.27, 0.93);
  add(frame, lemon, 0, 3, 0.36, 0.42, 0.57, 0.15, gem);
  // The three inlays stay in view even when the bars are below the bridge.
  const inlays = [-1, 0, 1].map((x) => add(frame, lemon, x, 3.43, 0, 0.74, 0.1, 0.54));
  const bars = group(frame, 0, 0, 0);
  const slats = Array.from({ length: 7 }, (_, i) =>
    add(bars, ink, (i - 3) * 0.41, 1.22, 0, 0.107, 2.49, 0.135),
  );
  for (const i of [0, 1]) add(bars, wood, 0, 0.29 + 1.86 * i, 0, 3, 0.22, 0.19);
  const clasp = add(bars, lemon, 0, 1.18, 0.22, 0.97, 1.05, 0.27, gem);
  function showDurability(hp: number) {
    inlays.forEach((light, i) => (light.visible = i < hp));
    slats[1].visible = slats[5].visible = hp >= 3;
    slats[2].visible = slats[4].visible = clasp.visible = hp >= 2;
  }
  return { frame, bars, showDurability };
}
export function treasure(root: T.Object3D, x: number, z: number) {
  const g = group(root, x, 0.46, z);
  for (let i = -2; i <= 2; i++) {
    add(
      g,
      i % 2 ? 0xff9566 : cream,
      Math.sin(i * 0.37) * 0.21,
      0.16 * Math.cos(i * 0.37),
      0,
      0.14,
      0.31,
      0.12,
      orb,
    ).rotation.z = -i * 0.37;
  }
  return g;
}
export function celebration(root: T.Object3D) {
  const stars = new T.Group();
  root.add(stars);
  for (let k = 0; k < 45; k++)
    add(stars, [lemon, coral, cream, mint][k % 4], 0, 0, 0, 0.144, 0.21, 0.1, gem);
  return (time: number, show: boolean) => {
    stars.visible = show;
    if (!show) return;
    stars.children.forEach((m, k) => {
      const t = (time * 0.67 + k * 0.43) % 1;
      const a = k * 2.4,
        r = t * (3 + (k % 4));
      m.position.set(Math.cos(a) * r, 1.6 + Math.sin(t * Math.PI) * 5, -15.8 + Math.sin(a) * r);
      m.rotation.z = time * 3.5 + k;
    });
  };
}
