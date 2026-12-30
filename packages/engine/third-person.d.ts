import type { Object3D, Vector3 } from '@tide3d/three';
import type { CharacterBody, Game } from './index.js';

type Pair = readonly [number, number];

export interface ThirdPersonOptions {
  /** Initial camera heading in radians. Zero looks along -Z. */
  yaw?: number;
  /** Horizontal distance behind the character. Defaults to 5.15. */
  distance?: number;
  /** Camera Y offset from the capsule center. Defaults to 2.25. */
  height?: number;
  /** Height of the ray origin and free camera aim, relative to the center. */
  aimHeight?: number;
  /** Horizontal distance to aim ahead of the character. Defaults to 3.1. */
  lookAhead?: number;
  /** Minimum and maximum height. Defaults to [0.35, 5], expanded to fit height. */
  heightRange?: Pair;
  /** Radians per viewport width and height units per viewport height. Defaults to [5, 6]. */
  sensitivity?: Pair;
  /** Speed factor for sprinting, at least 1. Defaults to 1.65. */
  sprintMultiplier?: number;
  /** Shorten the camera arm on a solid physics hit. Defaults to true. */
  occlusion?: boolean;
  /** Camera collision sphere in world units. Zero (default) uses the center ray. */
  cameraRadius?: number;
  /** Extra distance to leave before the hit along the arm. Defaults to 0.2. */
  clearance?: number;
}

export interface ThirdPersonInput {
  /** Replace game.input.axis() in camera space. Forward is [0, -1]. */
  axis?: Pair;
  /** Post-process the world-space XZ input before calling body.walk. */
  filter?: (x: number, z: number) => Pair;
  sprint?: boolean;
  /** Turn the character toward a target. False preserves the current facing. */
  face?: Object3D | Vector3 | false;
  /** Aim the camera and face the target, overriding drag and face for this tick. */
  lockOn?: Object3D | Vector3;
}

export class ThirdPersonController {
  constructor(game: Game<'physics'>, body: CharacterBody, options?: ThirdPersonOptions);
  /** Disabling stops horizontal input and freezes the camera. Physics continues. */
  enabled: boolean;
  readonly yaw: number;
  readonly height: number;
  /** Filtered movement intent, independent of collisions. */
  readonly moving: boolean;
  readonly sprinting: boolean;
  readonly occluded: boolean;
  /** Submit steering on tick. The camera follows the committed pose after physics. */
  update(input?: ThirdPersonInput): this;
  /** Restore the original heading and height, ignoring this tick's drag. */
  recenter(): this;
  /** Stop steering without destroying the character or camera. */
  dispose(): void;
}
