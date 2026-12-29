import type { InstancedMesh } from '@tide3d/three';
import type { Route } from './route.js';

export interface FlowView {
  /** Half-open interval in metres along the loop, wraps at the seam. */
  start?: number;
  /** Zero for counters only. Defaults to the entire loop. */
  span?: number;
}
export interface FlowOptions {
  length: number;
  /** Metres from centre line to each lane centre. Default 1.8. */
  offset?: number;
  /** Minimum longitudinal centre spacing. Default 4.5. */
  gap?: number;
  acceleration?: number;
  changeSeconds?: number;
  zone?: { start: number; end: number; side: -1 | 1 };
  agents: readonly { s: number; side: -1 | 1; cruise: number; speed?: number }[];
  /** Initial view only. */
  view?: FlowView;
}
export interface FlowStats {
  readonly tick: number;
  readonly passes: number;
  readonly changes: number;
  readonly waiting: number;
  readonly violations: number;
  readonly visible: number;
  /** Returned only for bound observations. */
  readonly poseBytes?: number;
  readonly summaryBytes?: number;
}
export interface FlowAgent {
  readonly id: number;
  /** Unwrapped distance. */
  readonly s: number;
  readonly x: number;
  readonly speed: number;
  readonly side: -1 | 1;
  readonly braking: boolean;
}
/** Persistent two-lane simulation. -1 is left and +1 is right along travel. */
export class Flow {
  constructor(options: FlowOptions);
  readonly stats: FlowStats;
  readonly agents: readonly FlowAgent[];
  /** Advance all agents once at 60 Hz and select the visible interval. */
  step(closed?: boolean, view?: FlowView): FlowStats;
  /** Select another interval without advancing time. */
  observe(view?: FlowView): FlowStats;
  /** Bind a full-capacity uncolored mesh once. Rust supplies the current route transforms. */
  bind(mesh: InstancedMesh, route: Route): this;
  /** Clear the bound mesh count and release ownership before calling sync(). */
  unbind(): void;
  /** Copy the selected poses in agent ID order. Mesh geometry faces local -Z. */
  sync(mesh: InstancedMesh, route: Route): number;
  dispose(): void;
}
