import type { InstancedMesh } from '@tide3d/three';

type Packet = Uint32Array | Float32Array;
export type GpuKernelOptions =
  | {
      /** Each row owns a translation xyz and an application scalar w. */ state: Float32Array;
      /** WGSL statements for one fixed step, with p: vec4f, i: u32, dt: f32 and controls. */
      update: string;
      controls?: Float32Array;
    }
  | {
      /** Full WGSL with a 1D compute entry point named main. */ shader: string;
      groups: number;
      state: Packet;
      data?: Packet;
      controls?: Packet;
      reportWords?: number;
    };

export class GpuKernel {
  constructor(options: GpuKernelOptions);
  readonly isGpuKernel: true;
  /** Requested fixed steps. */
  readonly tick: number;
  /** Submitted steps. Read the report explicitly to observe GPU completion. */
  readonly submittedTick: number;
  /** One opaque instanced mesh. The GPU writes world-space transforms. */
  bind(mesh: InstancedMesh, visibleCount?: number): this;
  controls(packet: Packet): this;
  /** Schedule up to 120 fixed steps before the next render or flushSimulation. A zero visibleCount hides output only. */
  step(steps?: number, visibleCount?: number): this;
  /** Native diagnostic. Synchronously waits for the submitted work. */
  read(): Uint32Array;
  /** Asynchronous on WebGPU. The native implementation waits for completion. */
  readAsync(): Promise<Uint32Array>;
  dispose(): void;
}
