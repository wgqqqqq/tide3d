import type { Curve, Object3D, Vector3 } from '@tide3d/three';

export interface RouteOptions {
  /** Equal arc-length intervals. Default 512. */
  segments?: number;
  /** Sample this far before and after each position for its tangent. Default one interval. */
  tangentStep?: number;
  /** Default curve.closed or false. Closed curves must have coincident endpoints. */
  closed?: boolean;
}

export interface RouteFrame {
  /** Distance from the start, wrapped on loops or clamped on open paths. */
  readonly s: number;
  readonly position: Vector3;
  readonly forward: Vector3;
  readonly right: Vector3;
  readonly yaw: number;
  readonly pitch: number;
  /** Horizontal right, world up, backwards along the tangent. */
  point(x?: number, y?: number, z?: number): Vector3;
}

/** Arc-length snapshot of a nonvertical 3D path. Distances use scene units. */
export class Route {
  constructor(curve: Curve<Vector3>, options?: RouteOptions);
  readonly length: number;
  readonly closed: boolean;
  readonly segments: number;
  readonly tangentStep: number;
  center(s: number): Vector3;
  frame(s: number): RouteFrame;
  /** Signed a - b, in [-length/2, length/2) on loops. */
  gap(a: number, b: number): number;
  /** Align local -Z with travel. slip adds a yaw angle in radians. */
  pose<T extends Object3D>(object: T, s: number, x?: number, height?: number, slip?: number): T;
  /** Closest point on the sampled centerline. x is signed lateral distance. */
  nearest(point: Vector3): { s: number; position: Vector3; x: number; distance: number };
  /** Visit count evenly spaced frames from start (default 0), excluding start + span. */
  each(
    range: { count: number; start?: number; span?: number },
    visit: (frame: RouteFrame, index: number) => void,
  ): void;
}
