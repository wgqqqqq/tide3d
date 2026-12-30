import type { Mesh, Object3D } from '@tide3d/three';

export interface ScatterOptions {
  /** Compile static transforms in Rust and snapshot compatible solid RGB8 material tints. Requires a Tide3D host. */
  bakeColors?: boolean;
  /** Width of each XZ cell in parent coordinates, centred on multiples of this size. Default 16. */
  cellSize?: number;
}

/** Built decoration nodes only. Counts are zero before build and after disposal. */
export interface ScatterSnapshot {
  readonly objects: number;
  /** Cells containing at least one eligible decoration. */
  readonly cells: number;
  readonly batches: number;
  readonly instances: number;
  /** Unmatched or ineligible meshes, mounted unchanged. */
  readonly singles: number;
  /** Direct children added to the parent. Actual GPU draw counts depend on the renderer. */
  readonly drawables: number;
}

/** One-shot builder for static decoration. Never submit actors, LOD or interactive objects.
 * @example
 * const grove = level.own(new StaticScatter(level.root));
 * grove.add(...rocks).build();
 */
export class StaticScatter {
  constructor(parent: Object3D, options?: ScatterOptions);
  /** Unattached meshes, in parent space. Set their transforms before calling build(). */
  add(...meshes: Mesh[]): this;
  /** Replace compatible leaves with InstancedMesh batches. Discard the authored meshes afterwards. */
  build(): this;
  snapshot(): ScatterSnapshot;
  /** Remove mounted nodes and free generated instance data. Geometry and materials stay shared. */
  dispose(): void;
}
