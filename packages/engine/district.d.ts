import type { BufferGeometry, Group, Matrix4, Object3D } from '@tide3d/three';

/** Seeded layout and instanced scenery with two explicit color palettes. */
export class District {
  constructor(seed?: number);
  random(): number;
  /** Visit the plots of a centered grid, excluding road width. */
  blocks(
    options: { columns: number; rows: number; size: number; street: number },
    visit: (x: number, z: number, width: number, column: number, row: number) => void,
  ): void;
  /** Copy a transform into a batch. Geometry is borrowed. Colors are sRGB hex. */
  stamp(geometry: BufferGeometry, transform: Matrix4, color: number, night?: number): void;
  /** Seal the batches and attach them as one movable group. */
  build(parent: Object3D): Group;
  night(value: boolean): void;
  /** Detach and release instances and materials. Geometry remains caller-owned. */
  dispose(): void;
}
