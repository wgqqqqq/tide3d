import * as T from '@tide3d/three';
import { Atmosphere, StaticScatter, type Level } from '@tide3d/engine';

const navy = 0x123452,
  gold = 0xffad20,
  mint = 0x85fff0;
const cube = new T.BoxGeometry(),
  ball = new T.SphereGeometry(1, 18, 12);
const stone = new T.IcosahedronGeometry(1, 0),
  ring = new T.TorusGeometry(1, 0.055, 6, 40);
const paint = new Map<number, T.MeshStandardMaterial>();

function part(
  parent: T.Object3D | StaticScatter,
  color: number,
  x: number,
  y: number,
  z: number,
  w: number,
  h: number,
  d: number,
  geometry: T.BufferGeometry = cube,
) {
  if (!paint.has(color)) paint.set(color, new T.MeshStandardMaterial({ color, roughness: 0.72 }));
  const mesh = new T.Mesh(geometry, paint.get(color)!);
  mesh.position.set(x, y, z);
  mesh.scale.set(w, h, d);
  mesh.castShadow = h > 0.13;
  parent.add(mesh);
  return mesh;
}

export const route = [
  [-4.8, 2.7],
  [-4.8, -3.2],
  [4.8, -3.2],
  [4.8, 2.7],
] as const;
export function reef(level: Level<'physics'>) {
  const root = level.root;
  level.own(new Atmosphere(root, { size: [28, 8, 21], rain: 0, shadows: true })).update(0, 10);
  const field = level.own(new StaticScatter(root, { cellSize: 40 }));
  part(field, 0x117e92, 0, -0.5, 0, 44, 0.7, 42).receiveShadow = true;
  let seed = 502;
  const rand = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;

  for (let i = 0; i < 150; i++) {
    const x = rand() * 26 - 13,
      z = rand() * 24 - 12;
    part(
      field,
      i % 2 ? 0x268b98 : 0x2294a1,
      x,
      -0.14,
      z,
      0.3 + rand() * 1.3,
      0.018,
      0.14 + rand() * 0.16,
      stone,
    );
  }
  for (let i = 0; i < 64; i++) {
    const theta = (2 * Math.PI * (i + rand())) / 64;
    const x = (9.2 + rand() * 2) * Math.sin(theta),
      z = (6.2 + rand() * 2.1) * Math.cos(theta);
    const h = (z > 3 ? 0.3 : 1.2) * (rand() + 0.6);
    part(field, [0x11556e, 0x186782, 0x3d6890][i % 3], x, 0, z, 1.5, h, 1.2, stone).rotation.y =
      theta;
    for (let j = -1; j < 2; j++) {
      const color = [0xf45e51, 0xff935b, 0x46d4b0, 0x7a6ad3][i % 4];
      const stalk = h * 0.64 + rand() * 0.65;
      part(field, color, x + j * 0.34, stalk * 0.8, z, 0.16, stalk * 0.7, 0.15, stone).rotation.z =
        -j * 0.35;
      part(field, i % 2 ? 0xffd58b : mint, x + j * 0.51, stalk * 1.42, z, 0.13, 0.13, 0.13, stone);
    }
  }
  // Signal cable between the four transponders.
  for (let i = 1; i < route.length; i++) {
    const [x, z] = route[i - 1],
      [tx, tz] = route[i];
    for (let j = 1; j < 17; j++)
      part(
        field,
        0xb2ebe2,
        x + ((tx - x) * j) / 17,
        -0.11,
        z + ((tz - z) * j) / 17,
        0.065,
        0.04,
        0.065,
        stone,
      );
  }
  field.build();
  const lamps = route.map(([x, z]) => {
    const unit = new T.Group();
    unit.position.set(x, 0, z);
    root.add(unit);
    const hoop = part(unit, mint, 0, 0.02, 0, 1, 1, 1, ring);
    hoop.rotation.x = Math.PI / 2;
    const lamp = part(unit, gold, 0, 0.53, 0, 0.3, 0.42, 0.3, stone);
    return { lamp, hoop };
  });
  const gate = new T.Group();
  part(gate, navy, 0, 0.44, 0, 0.32, 0.85, 3.6);
  for (let i = -2; i <= 2; i++)
    part(gate, 0xff6b50, 0, 0.88, i * 0.74, 0.4, 0.11, 0.42).rotation.y = 0.3;
  gate.position.set(0, 0, -3.2);
  level.add(gate);
  const latch = level.body(gate, { type: 'static', size: [0.46, 3, 3.6] });
  const craft = level.register('sub', new T.Group());
  const hull = new T.Group();
  craft.add(hull);
  part(hull, gold, 0, 0, 0, 0.92, 0.56, 0.56, ball);
  part(hull, navy, -0.37, 0, 0, 0.09, 0.58, 0.58, ball);
  part(hull, 0xe0ffff, 0.27, 0.18, 0.27, 0.51, 0.42, 0.42, ball);
  part(hull, 0x176c93, 0.28, 0.2, 0.33, 0.47, 0.39, 0.4, ball);
  part(hull, mint, 0.45, 0.43, 0.53, 0.14, 0.075, 0.055, ball);
  part(hull, navy, -0.4, 0.6, 0, 0.11, 0.52, 0.11);
  part(hull, 0xff6847, -0.34, 0.87, 0, 0.29, 0.12, 0.18);
  part(hull, navy, -0.93, 0, 0, 0.25, 0.2, 0.2, ball);
  const prop = part(hull, 0xfaf4cd, -1.1, 0, 0, 0.08, 0.9, 0.16);
  const bubbles = Array.from({ length: 30 }, (_, i) => {
    const s = 0.028 + rand() * 0.04;
    return part(root, 0x83ecee, rand() * 16 - 8, 0, rand() * 10 - 5, s, s, s, ball);
  });
  return {
    craft,
    gate,
    latch,
    lamps,
    animate(t: number, stage: number, dir: number) {
      prop.rotation.x = t * 18;
      hull.position.y = 0.1 * Math.sin(t * 3);
      hull.scale.x = dir;
      bubbles.forEach((b, i) => {
        b.position.y = ((i * 1.7 + t * 0.48) % 4) - 0.1;
      });
      lamps.forEach(({ lamp, hoop }, i) => {
        lamp.visible = stage === i;
        lamp.position.y = 0.72 + 0.21 * Math.sin(t * 3);
        lamp.rotation.y = t * 1.8;
        hoop.material = paint.get(i < stage ? mint : i === stage ? gold : navy)!;
        hoop.scale.setScalar(stage === i ? 1.12 + 0.09 * Math.sin(t * 4) : 0.82);
      });
    },
  };
}
