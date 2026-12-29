import type { InstancedMesh } from '@tide3d/three';

/** Independent, wrapping GPU instances on the XZ plane. No gameplay collision or CPU pose updates. */
export class GpuFlow {
  constructor(options: {
    /** [minX, minZ, maxX, maxZ] in world space, precision 1/1024, within ±16384. */
    bounds: readonly [number, number, number, number] | Float32Array;
    /** Copied once. Packed x, z, vx, vz rows. Velocity is in world units per second. */
    particles: Float32Array;
  });
  readonly count: number;
  readonly tick: number;
  bind(mesh: InstancedMesh): this;
  /** Advance whole 1/60 second ticks. Defaults to one. */
  step(steps?: number): this;
  seek(tick: number): this;
  restart(): this;
  unbind(): this;
  dispose(): void;
}
