import * as T from '@tide3d/three';

import { sportsCar } from './sport';
import { vehicle } from './fleet';
import {
  build,
  crane,
  bridgeTower,
  container,
  freighter,
  streetLight,
  gantry,
  arcade,
  towerBlock,
  finishes,
} from './architecture';
import { pavement } from './surfaces';

// Measure geometry without contact decals. This also includes turned wheels and mirrors.
export function measure(root: T.Object3D) {
  root.updateMatrixWorld(true);
  const box = new T.Box3();
  const point = new T.Vector3();
  root.traverse((node) => {
    if (!(node instanceof T.Mesh) || node.name === 'contact-shadow') return;
    const position = node.geometry.attributes.position;
    for (let i = 0; i < position.count; i++)
      box.expandByPoint(point.fromBufferAttribute(position, i).applyMatrix4(node.matrixWorld));
  });
  return box;
}
function onGround(model: T.Object3D) {
  const box = measure(model);
  const pivot = box.getCenter(new T.Vector3());
  pivot.y = box.min.y;
  model.position.sub(pivot);
  const root = new T.Group();
  root.add(model);
  return { root };
}
export const assets = {
  sedan: (color = 0x8eafbd) => vehicle('sedan', color),
  truck: (color = 0xb54521) => vehicle('truck', color),
  coupe: sportsCar,
  crane: () => onGround(build(crane)),
  ship: () => onGround(build(freighter)),
  container: (variant = 0) => onGround(build((p) => container(p, 0, 1.26, 0, variant))),
  bridge: () =>
    onGround(
      build((p) => {
        bridgeTower(p);
        p.box(finishes.iron, [0, -0.52, 0], [20.3, 1.05, 152]);
        for (const s of [-1, 1]) {
          p.box(finishes.concrete, [s * 9.32, 0.36, 0], [0.88, 0.73, 152]);
          p.box(finishes.yellow, [s * 0.15, 0.02, 0], [0.14, 0.03, 152]);
          for (let j = -9; j <= 9; j++)
            p.box(finishes.chalk, [s * 4.32, 0.02, j * 7.6], [0.17, 0.03, 4]);
          for (let j = -3; j <= 3; j++) streetLight(p, j * 22.5, s);
        }
      }),
    ),
  gantry: (closed = true) => onGround(build((p) => gantry(p, 0, closed))),
  lamp: () => onGround(build(streetLight)),
  arcade: (variant = 2) => onGround(build((p) => arcade(p, 0, 1, variant))),
  tower: (height = 42, width = 15) => onGround(build((p) => towerBlock(p, 0, 0, height, width))),
  asphalt: () => {
    const asphalt = pavement(1, 1);
    const root = build((p) => {
      p.box(asphalt, [0, 0, 0], [9, 0.29, 9]);
      for (const s of [-1, 1]) {
        p.box(finishes.yellow, [s * 0.13, 0.149, 0], [0.092, 0.014, 8.99]);
        p.box(finishes.chalk, [s * 4.21, 0.149, 0], [0.135, 0.014, 8.99]);
      }
    });
    return onGround(root);
  },
};
