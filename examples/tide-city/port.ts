import * as T from '@tide3d/three';
import { vehicle, palette } from '../harbor-kit/fleet';
import { Panels } from '../apex-drive/surface';
import {
  generator,
  crane,
  towerBlock,
  bridgeTower,
  container,
  streetLight,
  gantry,
  arcade,
  freighter,
  harborWater,
  finishes,
} from '../harbor-kit/architecture';
import { pavement } from '../harbor-kit/surfaces';
import { closure, gates, finish, rail } from './drive';
const { iron, steel, chalk, yellow, concrete, amber, tail, coal, warm, jade, ice } = finishes;
function skyline(p: Panels) {
  const random = generator(3511);
  for (const s of [-1, 1]) {
    for (let i = 0; i < 39; i++) {
      const z = 52 - i * 21;
      const x = s * (random() * 55 + (z < -365 ? 38 : 93));
      towerBlock(p, x, z, 13 + random() ** 2 * 80, 10 + random() * 14, i);
    }
    for (let i = 0; i < 16; i++)
      towerBlock(
        p,
        s * (19 + random() * 4),
        -398 - i * 18,
        10 + random() ** 2 * 39,
        11 + random() * 5,
        i + 1,
      );
    for (let i = 0; i < 9; i++)
      towerBlock(p, s * (i * 16 + 6), -708 - random() * 39, 15 + random() * 73, 14, i);
  }
}
function cargo(p: Panels) {
  const random = generator(31261);
  for (const s of [-1, 1]) {
    for (const z of [22, -15, -60, -389, -456]) crane(p, 23 * s, z + s * 11, s);
    for (let i = 0; i < 12; i++) {
      const z = 20 - i * 9.4;
      if (i % 6 === 3) continue;
      const n = 1 + Math.floor(random() * (s > 0 ? 2 : 3));
      for (let j = 0; j < n; j++) {
        const x = (13 + ((i * 3) % 5) * 0.6) * s,
          y = j * 2.56 + 1.3;
        container(
          p,
          x,
          y,
          z,
          Math.floor(random() * 6),
          (i + j * 2) % 5 >= 2 ? 0 : ((i + j) % 2) + 1,
        );
      }
    }
  }
}
function highway(p: Panels) {
  p.box(iron, [0, -0.59, -344], [20.3, 1.12, 750]);
  for (const s of [-1, 1]) {
    for (const d of [0, 430, 570, 690])
      p.box(concrete, [s * 30, -0.63, -d], [41, 1.1, d === 0 ? 188 : 136]);
    p.box(concrete, [s * (rail + 0.44), 0.26, -344], [0.88, 0.57, 750]);
    p.box(steel, [s * 9.44, 0.87, -344], [0.145, 0.108, 750]);
    p.box(chalk, [s * 8.34, 0.012, -344], [0.18, 0.014, 750]);
    p.box(yellow, [s * 0.165, 0.014, -344], [0.11, 0.018, 750]);
    for (let j = 0; j < 98; j++) {
      const z = 22 - j * 7.6;
      p.box(chalk, [s * 4.3, 0.013, z], [0.144, 0.019, 3.9]);
      p.box(iron, [s * 9.44, 0.66, z], [0.112, 0.68, 0.112]);
      p.box(iron, [s * 8.858, 0.25, z], [0.015, 0.51, 0.052]);
      p.box(steel, [s * 8.89, 0.55, z], [0.12, 0.044, 7.57]);
      p.box(amber, [s * 8.835, 0.4, z], [0.064, 0.095, 0.38]);
    }
    for (let j = 0; j < 32; j++) {
      const z = 12 - j * 22.5;
      streetLight(p, z, s, j % 2 === 0);
    }
  }
  // Lane signals mark the merge and the entrance to the city.
  gantry(p, -159, true);
  gantry(p, -388);
  const segment = (closure.to - closure.from) / 8;
  for (let i = 0; i < 8; i++) {
    const z = -closure.from - i * segment;
    p.box(concrete, [0, 0.49, z - segment / 2], [closure.divider * 2, 1, segment]);
    p.box(tail, [0, 1.11, z], [0.26, 0.25, 0.32]);
  }
  for (const s of [closure.from, closure.to]) {
    p.box(iron, [4.4, 0.78, -s], [8.68, 1.56, 2 * (closure.face - 0.06)]);
    for (let j = 0; j < 10; j++)
      for (const k of [-1, 1])
        p.box(
          amber,
          [0.55 + 0.85 * j, 0.78 + k * 0.31, -s + 0.38],
          [0.269, 0.812, 0.04],
          [0, 0, -0.72 * k],
        );
    for (let j = 0; j < 6; j++) p.box(tail, [0.68 + j * 1.51, 1.7, -s], [0.36, 0.21, 0.31]);
  }
  for (let j = 0; j < 8; j++) {
    const z = -148 - j * 8.6;
    for (const k of [-1, 1])
      p.box(yellow, [4.25 + k * 0.43, 0.027, z], [0.24, 0.018, 1.51], [0, -0.7 * k, 0]);
  }
  // Painted light strips and suspended markers keep the driving surface clear.
  for (const g of gates) {
    for (const s of [-1, 1]) {
      for (let i = 0; i < 7; i++)
        p.box(jade, [g.x + s * 1.905, 0.026, -g.at + i * 1.74], [0.096, 0.012, 1.41]);
      for (let j = 0; j < 2; j++) {
        if (g.at !== gates[1].at)
          p.box(
            jade,
            [g.x + s * 0.437, 4.56 + j * 0.47, -g.at],
            [1.011, 0.146, 0.093],
            [0, 0, s * 0.493],
          );
        p.box(
          jade,
          [g.x + s * 0.56, 0.028, -g.at + 1.44 + j * 3.2],
          [0.148, 0.011, 1.619],
          [0, s * 0.755, 0],
        );
      }
    }
    p.box(jade, [g.x, 0.027, -g.at], [3.91, 0.016, 0.22]);
  }
  for (const s of [-1, 1]) p.box(iron, [s * 9.24, 4, -finish], [0.5, 8, 0.5]);
  p.box(iron, [0, 7, -finish], [18, 1.94, 0.63]);
  for (let j = 0; j < 30; j++) {
    p.box(
      j % 2 ? ice : jade,
      [j * 0.6 - 8.7, 7 + (j % 2 ? -0.37 : 0.37), -finish + 0.33],
      [0.6, 0.74, 0.07],
    );
    p.box(chalk, [j * 0.56 - 8.1, 0.02, -finish + (j % 2 ? -0.28 : 0.28)], [0.56, 0.02, 0.56]);
  }
}
export function port(scene: T.Scene) {
  const buildings = new Panels();
  skyline(buildings);
  scene.add(buildings.group(false));
  const port = new Panels();
  cargo(port);
  for (const z of [-151, -342]) bridgeTower(port, z);
  highway(port);
  scene.add(port.group());
  const paving = pavement();
  const street = new T.Mesh(new T.PlaneGeometry(17.95, 750), paving);
  street.rotation.x = -Math.PI / 2;
  street.position.z = -344;
  street.receiveShadow = true;
  scene.add(street);
  const signs = new Panels();
  for (const side of [-1, 1]) {
    for (let i = 0; i < 13; i++) {
      const z = -410 - i * 18 + side * 3.5;
      arcade(signs, z, side, i);
      if (i % 3 === 0)
        for (let k = 0; k < 3; k++)
          signs.line(
            coal,
            [
              [-12, 11 + k * 0.38, z],
              [0, 9 + k * 0.24, z - 0.7],
              [12, 10.8 + k * 0.28, z],
            ],
            0.035,
          );
    }
    // Parking bays sit beyond the barrier, clear of the active lanes and crane legs.
    for (const [i, z] of [-8.2, -64.6, -370, -378, -388].entries()) {
      const parking = vehicle(
        i === 3 ? 'truck' : 'sedan',
        palette[(i + (side > 0 ? 1 : 3)) % palette.length],
      );
      parking.root.position.set(side * 11.79, z < -350 ? -0.04 : -0.08, z);
      parking.root.rotation.y = (side === 1 ? 0 : Math.PI) + 0.14;
      scene.add(parking.root);
      for (const s of [-1, 1])
        signs.box(
          chalk,
          [side * 11.76, z < -350 ? -0.039 : -0.07, z + 3.07 * s],
          [3.36, 0.024, 0.091],
        );
    }
    signs.box(concrete, [side * 56, -2, -540], [94, 3.91, 354]);
    signs.box(iron, [side * 55, -2.25, -362.9], [91, 1.5, 0.38]);
    for (let j = 0; j < 16; j++) {
      signs.box(coal, [side * (12 + j * 4), -2, -362.56], [0.66, 3.2, 0.56]);
      signs.box(amber, [side * (12 + j * 4), 0.19, -363], [0.32, 0.38, 0.32]);
    }
    signs.box(iron, [side * 123, -1, -190], [90, 2, 520]);
    for (let j = 0; j < 12; j++) {
      const z = -103 - j * 22;
      signs.box(steel, [side * 79, 1.2, z], [2, 5.2, 2]);
      signs.box(warm, [side * 79, 3.8, z], [1, 0.26, 1]);
    }
  }
  scene.add(signs.group());
  // Harbour traffic beyond the cable stays, on a separate quay below the roadway.
  const ship = new Panels();
  for (const side of [-1, 1]) {
    const x = side * (side > 0 ? 34 : 43),
      z = side > 0 ? -292 : -205;
    freighter(ship, x, z, side);
  }
  scene.add(ship.group(false));
  const sea = harborWater();
  sea.position.set(0, -3.3, -330);
  scene.add(sea);
}
