import type { InstancedMesh } from '@tide3d/three';
import type { RoadNetwork, NetworkFlowOptions, NetworkStats, NetworkView } from './network.js';

export interface GpuNetworkStats extends NetworkStats {
  /** The last inspected tick. Only tick and visible advance without a readback. */
  readonly observedTick: number;
  readonly moving: number;
  readonly poseBytes: number;
  readonly summaryBytes: number;
}

/** Optional GPU lane simulation. Up to 128 nodes, 256 edges and 128 agents per region.
 * Positions use 1/60000 m units, speeds use 1/1000 m/s units. 60 steps per second.
 * A view must enclose a prefix of whole regions and exclude the rest. */
export class GpuNetworkFlow {
  constructor(road: RoadNetwork, options: Omit<NetworkFlowOptions, 'parallel'>);
  readonly stats: GpuNetworkStats;
  /** Bind an opaque mesh with capacity for all agents. */
  bind(mesh: InstancedMesh): this;
  step(closed?: number, view?: NetworkView): GpuNetworkStats;
  /** Submit 1–120 steps. A closure affects only region zero. Render before changing it. */
  advance(steps: number, closed?: number, view?: NetworkView): GpuNetworkStats;
  observe(view?: NetworkView): GpuNetworkStats;
  /** Native only. Synchronizes with the GPU after rendering. Avoid per-frame reads. */
  inspect(): GpuNetworkStats;
  /** Read the per-region summary for a rendered tick. */
  inspectAsync(): Promise<GpuNetworkStats>;
  dispose(): void;
}
