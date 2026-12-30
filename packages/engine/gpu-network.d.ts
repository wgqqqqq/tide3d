import type { InstancedMesh } from '@tide3d/three';
import type {
  RoadNetwork,
  NetworkClosure,
  NetworkAgentOptions,
  NetworkFlowOptions,
  NetworkStats,
  NetworkView,
} from './network.js';

export interface GpuNetworkStats extends NetworkStats {
  /** The last inspected tick. Only tick and visible advance without a readback. */
  readonly observedTick: number;
  readonly moving: number;
  readonly poseBytes: number;
  readonly summaryBytes: number;
}

/** Optional GPU lane simulation. Up to 128 nodes, 256 edges and 128 agents per region.
 * Positions use 1/60000 m units, speeds use 1/1000 m/s units. 60 steps per second.
 * A view may enclose any set of whole regions, including none. Partial clips are rejected. */
export class GpuNetworkFlow {
  constructor(
    road: RoadNetwork,
    options: Omit<NetworkFlowOptions, 'parallel' | 'agents'> & {
      agents: readonly Omit<NetworkAgentOptions, 'id'>[];
    },
  );
  readonly stats: GpuNetworkStats;
  /** Latest step submitted to the GPU. Readbacks are tagged with stats.observedTick. */
  readonly submittedTick: number;
  /** Bind an opaque mesh with capacity for all agents. */
  bind(mesh: InstancedMesh): this;
  step(closed?: NetworkClosure, view?: NetworkView): GpuNetworkStats;
  /** Submit 1–120 steps. A closure affects one region. Submit pending steps before changing it. */
  advance(steps: number, closed?: NetworkClosure, view?: NetworkView): GpuNetworkStats;
  observe(view?: NetworkView): GpuNetworkStats;
  /** Native only. Synchronizes with the GPU after rendering. Avoid per-frame reads. */
  inspect(): GpuNetworkStats;
  /** Read the per-region summary for a rendered tick. */
  inspectAsync(): Promise<GpuNetworkStats>;
  dispose(): void;
}
