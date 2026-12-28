import type { BufferGeometry, Camera, Object3D, Mesh } from '@tide3d/three';

export interface DetailOptions {
  /** Representative local diameter at the object's pivot. */
  size: number;
  /** Select lower detail below this fraction of viewport height. Defaults to 0.1. */
  below?: number;
}

export interface DetailSnapshot {
  /** Registered roots, including offscreen objects. */
  objects: number;
  high: number;
  low: number;
  /** Geometry switches per root since construction, including initial reductions. */
  switches: number;
  /** Triangle estimates for registered parts before visibility tests or batching. */
  fullTriangles: number;
  selectedTriangles: number;
}

/** Borrow shared static geometry. Keep nodes, materials and gameplay state intact.
 * Treat registered parts as immutable until removed. Use level.own() for cleanup. */
export class DetailLevels {
  readonly size: number;
  /** Hysteresis in [0,1), relative to the threshold in each direction. Defaults to 0.08. */
  constructor(options?: { hysteresis?: number });
  /** Select between the mesh's current geometry and a simpler version. */
  add(mesh: Mesh, reduced: BufferGeometry, options: DetailOptions): this;
  /** Switch matching descendants of a prefab as a unit. Unmapped parts are unchanged. */
  add(
    root: Object3D,
    reduced: ReadonlyMap<BufferGeometry, BufferGeometry>,
    options: DetailOptions,
  ): this;
  /** Call after updating the perspective or orthographic camera and before rendering. */
  update(camera: Camera): this;
  snapshot(): DetailSnapshot;
  /** Restore original geometry. Does not dispose borrowed resources. */
  remove(root: Object3D): boolean;
  dispose(): void;
}
