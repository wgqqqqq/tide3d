import type { Mesh, Object3D } from '@tide3d/three';

/** Static, detached solid-color decorations. Near uses actual meshes, far uses
 * a single tinted oriented-box proxy. All coordinates are parent-local. */
export class StaticCluster {
  /** Drop far parts whose second-largest dimension is below minSize.
   * Always keep at least the dominant part. */
  constructor(parent: Object3D, options?: { minSize?: number; bakeColors?: boolean });
  /** Only transfer resources not shared with another cell. */
  own<T extends { dispose(): void }>(resource: T): T;
  add(...meshes: Mesh[]): this;
  build(detail?: 'near' | 'far'): this;
  snapshot(): Readonly<{
    detail: 'near' | 'far';
    parts: number;
    sourceTriangles: number;
    triangles: number;
    drawables: number;
  }>;
  dispose(): void;
}
