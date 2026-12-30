import type { InstancedMesh } from '@tide3d/three';

export interface RoadNode {
  readonly x: number;
  readonly z: number;
}
export interface RoadGraph {
  readonly nodes: readonly RoadNode[];
  /** Pairs of node indices. Edges work in both directions. */
  readonly edges: readonly (readonly number[])[];
}
/** One connected or disconnected graph, up to 8192 nodes and 131072 undirected edges. */
export class RoadNetwork {
  /** Centred XZ grid, row-major. Each node connects to +X then +Z. Default spacing 20. */
  static grid(columns: number, rows: number, spacing?: number): RoadNetwork;
  constructor(graph: RoadGraph);
  readonly nodes: readonly RoadNode[];
  readonly edges: readonly (readonly [number, number])[];
  /** Includes endpoints. An empty path means no connection. Pass one edge ID or a list, or -1 to reopen all. */
  path(from: number, to: number, closed?: number | readonly number[]): number[];
  /** First lane per source/goal pair, row-major. Edge i uses 2*i forward, 2*i+1 reverse.
   * A missing route or identical endpoints use 0xffffffff. Above 512 nodes, use path() instead. */
  nextLanes(closed?: number | readonly number[]): Uint32Array;
  /** Release cached preview routes. Calling path() again recreates them on demand. */
  dispose(): void;
}
export interface NetworkView {
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
}
export interface NetworkAgentOptions {
  /** Persistent ID. Set for every agent or none. Single Rust network only. */
  id?: string;
  /** Initial directed link. */
  from: number;
  to: number;
  /** Station to visit, alternating with the initial from. Defaults to to. */
  goal?: number;
  /** Initial distance along the link in metres. Defaults to the midpoint. */
  progress?: number;
  /** Cruise speed in metres per second. */
  speed: number;
}
export interface NetworkRegion extends RoadNode {
  /** Optional unique, nonempty name. Use it to address a closure independently of draw order. */
  readonly id?: string;
  readonly speedScale?: number;
}
/** An edge index closes the first region for compatibility. -1 opens all regions. */
export type NetworkClosure = number | { readonly region: string; readonly edge: number };
export interface NetworkFlowOptions {
  agents: readonly NetworkAgentOptions[];
  /** Independent copies in XZ. Each repeats the initial agents. */
  regions?: readonly NetworkRegion[];
  /** Allow native worker threads for large regional worlds. Defaults to true. */
  parallel?: boolean;
  /** Positive offset to the right of the link in metres. Defaults to 1.35. */
  offset?: number;
  /** Minimum longitudinal spacing in metres. Defaults to 4. */
  gap?: number;
  view?: NetworkView;
}
export interface NetworkAgent extends RoadNode {
  /** Local simulation slot, independent of draw order. Do not persist it. */
  readonly id: number;
  /** Application ID in a named network. */
  readonly key?: string;
  readonly yaw: number;
  readonly speed: number;
  readonly from: number;
  readonly to: number;
  readonly goal: number;
  /** During a turn this starts negative on the outgoing link. */
  readonly progress: number;
  readonly trips: number;
}
export interface NetworkStats {
  readonly tick: number;
  readonly delivered: number;
  readonly waiting: number;
  readonly stranded: number;
  readonly rerouted: number;
  readonly occupants: number;
  readonly violations: number;
  readonly visible: number;
  /** On retained views, moving agents across the whole network, including those outside the view. */
  readonly moving?: number;
  /** Retained view readbacks since the last update, in bytes. Zero for bind() without inspection. */
  readonly poseBytes?: number;
  /** Retained summary bytes per observation. Excludes input windows and scalar arguments. */
  readonly summaryBytes?: number;
}
export class NetworkFlow {
  /** Agents that skipped a straight-line decision on the last fixed tick. Single graph with view. */
  readonly cruising: number;
  constructor(road: RoadNetwork, options: NetworkFlowOptions, saved?: string);
  /** Persistent ID for a visible instance slot. Requires named agents. */
  keyAt(index: number): string;
  /** Single committed pose, even outside the view. Requires named agents. */
  get(key: string): NetworkAgent | undefined;
  /** Opaque state including queues, restricted roads and fixed tick. Requires named agents. */
  snapshot(): string;
  readonly stats: NetworkStats;
  /** Workers allowed by the most recent simulation step. Web currently uses one. */
  readonly workerCount: number;
  /** Workers allowed by the most recent bound mesh export. */
  readonly exportWorkerCount: number;
  /** Maximum available workers for this flow. */
  readonly workerLimit: number;
  /** Stable agent ID for a visible instance slot. Regional flows read the snapshot on demand. */
  idAt(index: number): number;
  /** Sorted by stable agent ID. Slots may change when the window moves. */
  readonly agents: readonly NetworkAgent[];
  /** Advance at 60 Hz. An edge list replaces all closures on a single network.
   * The decision window also limits drawing unless drawView is specified.
   * Single graph only for separate windows. Use null to draw all agents. */
  step(
    closed?: NetworkClosure | readonly number[],
    view?: NetworkView,
    drawView?: NetworkView | null,
  ): NetworkStats;
  /** Run 1–120 fixed steps under the same closure, observing only the last one. */
  advance(
    count: number,
    closed?: NetworkClosure | readonly number[],
    view?: NetworkView,
    drawView?: NetworkView | null,
  ): NetworkStats;
  /** Change the view without advancing the simulation. */
  observe(view?: NetworkView): NetworkStats;
  /** Bind one or more uncolored meshes to the same Rust view. Each requires room
   * for all agents. Read poses through get() or agents. JS matrices stay unchanged. */
  bind(mesh: InstancedMesh, ...others: InstancedMesh[]): this;
  /** Release the binding and zero the mesh count. Use sync() to populate the JS instance buffer. */
  unbind(): void;
  /** Set mesh.count and copy transforms at y=0 with local -Z forward. */
  sync(mesh: InstancedMesh, ...others: InstancedMesh[]): number;
  dispose(): void;
}
