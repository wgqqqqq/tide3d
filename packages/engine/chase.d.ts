import type { Camera } from '@tide3d/three';
import type { Route } from './route.js';

export interface FollowRouteOptions {
  /** Eye offset to the right of x. Default 0. */
  offset?: number;
  /** Eye height above the route. Default 3. */
  height?: number;
  /** Eye distance back along the tangent. Default 7. */
  distance?: number;
  /** Target distance ahead on the route. Default 8. */
  ahead?: number;
  /** Target offset to the right of x on the upcoming segment. Default 0. */
  lead?: number;
  /** Target height above the route. Default 0.5. */
  targetHeight?: number;
  /** Blend from the current tangent (0) to the upcoming segment (1, default). */
  turn?: number;
}

/** Set a root camera's pose at distance s and lateral position x. Leaves the lens unchanged. */
export function followRoute<T extends Camera>(
  camera: T,
  route: Route,
  s: number,
  x?: number,
  options?: FollowRouteOptions,
): T;
