import * as T from '@tide3d/three';
import { UNIT_BOX, UNIT_CYL8 } from './batch';
import type { Palette } from './materials';

type Point = [number, number, number];

export function buildDetail(staticStage: T.Group, p: Palette): void {
  const steel = p.distantSteel;
  const up = new T.Vector3(0, 1, 0);
  function frame(x: number, y: number, z: number, yaw = 0) {
    const g = new T.Group();
    g.position.set(x, y, z);
    g.rotation.y = yaw;
    staticStage.add(g);
    return g;
  }
  function part(
    g: T.Group,
    mat: T.Material,
    at: Point,
    size: Point,
    geo: T.BufferGeometry = UNIT_BOX,
  ) {
    const m = new T.Mesh(geo, mat);
    m.position.set(...at);
    m.scale.set(...size);
    m.castShadow = m.receiveShadow = mat !== steel && mat !== p.beaconAmber;
    g.add(m);
    return m;
  }
  function brace(g: T.Group, mat: T.Material, a: Point, b: Point, width: number) {
    const dir = new T.Vector3(...b).sub(new T.Vector3(...a));
    const m = part(g, mat, a, [width, dir.length(), width]);
    m.position.addScaledVector(dir, 0.5);
    m.quaternion.setFromUnitVectors(up, dir.normalize());
  }

  // Work in the local axes of terrain.ts's three pylons. The jib loads feed
  // into the outside columns, leaving the central illuminated shaft exposed.
  for (const [x, z, h, w, yaw] of [
    [-54, -92, 82, 10, 0.32],
    [48, -104, 68, 9.5, -0.24],
    [82, -88, 56, 8.5, -0.45],
  ]) {
    const g = frame(x, 0, z, yaw);
    const roof = h - 2,
      jib = h * 0.82;
    for (const side of [-1, 1]) {
      const edge = side * w * 0.49;
      part(g, steel, [edge, roof / 2, w * 0.32], [1.3, roof, 1.8]);
      const face = side * w * 0.17;
      brace(g, steel, [0.45 * w, jib - 1.2 * w, face], [1.75 * w, jib - 1, face], 0.9);
      brace(g, steel, [0, roof + 1.5, face], [1.9 * w, jib + 1.5, face], 0.42);
    }
    for (const y of [jib - w * 1.2, jib, roof - 1])
      part(g, steel, [0, y, 0], [w + 3.2, 1.3, w * 0.65 + 3]);
    part(g, steel, [-1, roof + 1.3, 0], [w * 0.68, 2.6, w * 0.52]);
    part(g, steel, [-2, roof + 5, 0], [0.65, 5, 0.65]);
    part(g, p.beaconAmber, [-2, roof + 7.95, 0], [0.95, 1, 0.95]);
    part(g, p.beaconAmber, [1.95 * w, jib + w * 0.21 + 0.35, 0], [1, 0.8, 1]);
  }

  // Warren truss over the valley span. A portal pier carries the free end.
  const viaduct = frame(42, 32, -100, -0.18);
  for (const side of [-1, 1]) {
    const z = side * 2.4;
    part(viaduct, steel, [0, 6.1, z], [92, 0.65, 0.8]);
    part(viaduct, steel, [0, -3, z], [92, 0.65, 0.65]);
    for (let i = 0; i < 16; i++) {
      const x = -46 + i * 5.75;
      const dy = i % 2 ? 2 : -2;
      brace(viaduct, steel, [x, 4.1 + dy, z], [x + 5.75, 4.1 - dy, z], 0.45);
    }
    part(viaduct, steel, [-41, -18, z], [2.5, 32, 2.2]);
    brace(viaduct, steel, [-41, -11, z], [-31, -2, z], 1.3);
  }
  for (let i = 0; i <= 8; i++) {
    const x = -46 + i * 11.5;
    part(viaduct, steel, [x, -2.65, 0], [0.8, 1.5, 6.2]);
    for (const z of [-2.4, 2.4]) part(viaduct, steel, [x, 4.1, z], [0.5, 4, 0.5]);
  }
  for (const y of [-4, -12, -20, -28]) part(viaduct, steel, [-41, y, 0], [3.2, 1.5, 7.4]);

  // Reinforce the belt between the three existing pairs of stanchions.
  const belt = frame(11.4, 2.05, -0.15, Math.atan2(-8.4, -3.9));
  const span = Math.hypot(8.4, 3.9) * 0.34;
  for (const x of [-0.55, 0.55]) {
    part(belt, p.darkSteel, [x, -0.89, 0], [0.13, 0.14, span * 2]);
    for (let i = -4; i < 4; i++) {
      const dy = i % 2 ? 0.35 : -0.35;
      brace(
        belt,
        p.armorSlate,
        [x, -0.55 + dy, (i * span) / 4],
        [x, -0.55 - dy, ((i + 1) * span) / 4],
        0.11,
      );
    }
    for (const z of [-span, 0, span]) {
      part(belt, p.gunmetal, [x, -1.9, z], [0.55, 0.3, 0.56]);
      part(belt, p.yellow, [x, -1.7, z], [0.32, 0.1, 0.32]);
    }
  }

  // Each furnace roof has a ladder opening on the fan side and a guarded
  // platform for servicing the two exhaust stacks.
  for (const [x, z, yaw] of [
    [8.6, -3.4, -0.32],
    [-9.6, -4.4, 0.52],
  ]) {
    const g = frame(x, 0, z, yaw);
    part(g, p.gunmetal, [-0.75, 3.57, 0], [3.42, 0.16, 3.16]);
    for (const side of [-1, 1]) {
      const railZ = side * 1.49;
      const end = side === 1 ? -1.5 : -2.37;
      for (const y of [4.1, 4.58])
        part(g, p.yellow, [(end + 0.86) / 2, y, railZ], [0.92 - end, 0.065, 0.065]);
      for (const px of [end, -0.32, 0.86]) part(g, p.darkSteel, [px, 4.1, railZ], [0.08, 1, 0.08]);
      const ladderX = -1.96 + side * 0.32;
      part(g, p.darkSteel, [ladderX, 2.66, 1.68], [0.075, 3.9, 0.075]);
      for (const y of [1.15, 3.03]) part(g, p.darkSteel, [ladderX, y, 1.55], [0.08, 0.08, 0.34]);
      const pipeZ = side * 0.72;
      for (const y of [4.28, 5.55, 7.42])
        part(g, p.darkSteel, [1.65, y, pipeZ], [0.33, 0.2, 0.33], UNIT_CYL8);
      part(g, p.armorSlate, [1.65, 4.64, pipeZ], [0.29, 0.6, 0.29], UNIT_CYL8);
    }
    part(g, p.armorSlate, [1.65, 5.55, 0], [0.17, 0.16, 1.44]);
    for (const y of [4.1, 4.58]) part(g, p.yellow, [-2.37, y, 0], [0.065, 0.065, 3]);
    part(g, p.darkSteel, [-2.37, 4.1, 1.49], [0.08, 1, 0.08]);
    for (let i = 0; i < 10; i++)
      part(g, p.armorSlate, [-1.96, 1 + i * 0.29, 1.68], [0.7, 0.06, 0.09]);
    for (const y of [1.48, 1.99, 2.5]) part(g, p.darkSteel, [-0.35, y, 1.48], [2.3, 0.1, 0.25]);
    part(g, p.beaconAmber, [0.86, 4.72, 1.49], [0.16, 0.24, 0.16]);

    // Segmented inlet casing and a louvered guard, clear of the impeller.
    for (let i = 0; i < 12; i++) {
      const a = (i * Math.PI) / 6;
      const pos: Point = [-2.44, 2.15 + 0.95 * Math.cos(a), 0.95 * Math.sin(a)];
      part(g, p.armorSlate, pos, [0.27, 0.13, 0.52]).rotation.x = a;
    }
    for (const y of [-0.6, -0.3, 0, 0.3, 0.6]) {
      const chord = 2 * Math.sqrt(0.95 ** 2 - y ** 2);
      part(g, p.armorSlate, [-2.539, 2.15 + y, 0], [0.08, 0.055, chord]).rotation.z = 0.35;
    }
  }

  // Two short flights cross the stepped plinth between the forward legs.
  const access = frame(-1.5, 0, -2);
  const steps = [
    [6.9, 0.17, 0.44],
    [6.17, 0.36, 1.03],
    [5.5, 0.51, 0.38],
    [5.1, 0.68, 0.48],
  ];
  for (const [z, h, depth] of steps) {
    part(access, p.gunmetal, [0, h / 2, z], [2.1, h, depth]);
    part(access, p.yellow, [0, h, z + depth / 2 - 0.04], [2.1, 0.025, 0.08]);
  }
  for (const x of [-1, 1]) {
    for (const [z, h] of [
      [6.9, 0.17],
      [6.17, 0.36],
      [5.1, 0.68],
    ])
      part(access, p.darkSteel, [x, h + 0.46, z], [0.08, 0.94, 0.08]);
    brace(access, p.yellow, [x, 1.08, 6.95], [x, 1.61, 5.05], 0.075);
  }
}
