import type { Object3D } from '@tide3d/three';
import type { NavGrid } from './navigation.js';
/** Moves a script-owned object along a grid in its parent's XZ plane.
 * Use a single movement controller. Do not use on a dynamic body. */
export class GridNavigator {
  constructor(
    object: Object3D,
    grid: NavGrid,
    options?: {
      /** Local XZ of the centre of cell [0,0]. */ origin?: readonly [number, number];
      cellSize?: number;
      speed?: number;
    },
  );
  readonly status: 'idle' | 'moving' | 'blocked' | 'arrived';
  /** Local coordinates are rounded to the nearest grid centre. */
  moveTo(x: number, z: number): this;
  /** Call once per simulation step. A blocked route retries on grid edits. */
  update(delta: number): GridNavigator['status'];
  stop(): void;
}
