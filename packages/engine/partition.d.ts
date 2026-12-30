/** XZ world position. Pass a three.js Vector3 directly. */
export type PartitionPoint = { readonly x: number; readonly z: number } | readonly [number, number];
export interface PartitionRadii {
  /** Inclusive radius in whole cells. -1 selects proxies only. Default 0. */
  near?: number;
  /** Inclusive outer radius, in whole cells, from 0 through 255. */
  far?: number;
}

export interface PartitionCell<T> {
  readonly key: string;
  /** Integer cell coordinates relative to the grid origin. */
  readonly x: number;
  readonly z: number;
  readonly detail: 'near' | 'far';
  /** Occupants in source order. Store descriptors rather than live meshes in the manifest. */
  readonly items: readonly T[];
}

export interface PartitionOptions<T> extends PartitionRadii {
  cellSize: number;
  /** Lower XZ corner of cell 0,0. Default [0, 0]. */
  origin?: readonly [number, number];
  readonly items: readonly T[];
  /** Build a fresh representation. Its handle exclusively owns this visit. */
  mount(cell: PartitionCell<T>): { dispose(): void };
}

export class WorldPartition<T extends { readonly x: number; readonly z: number }> {
  constructor(options: PartitionOptions<T>);
  /** Same grid for simulated entities even when their cell has no resident assets. */
  cellAt(point: PartitionPoint): string;
  /** Returns true on a view change. The optional radii apply only to this update. */
  update(point: PartitionPoint, radii?: PartitionRadii): boolean;
  readonly stats: {
    near: string[];
    far: string[];
    loaded: number;
    retired: number;
    updates: number;
  };
  dispose(): void;
}
