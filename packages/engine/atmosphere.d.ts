import type { Object3D } from '@tide3d/three';

export interface AtmosphereOptions {
  /** Storm streak count (0..8192). Set 0 for lighting only. Default 256. */
  rain?: number;
  /** Single directional shadow covering the configured bounds. Enable mesh castShadow / receiveShadow. */
  shadows?: boolean;
  /** Bottom centre of the rain field in root coordinates. Default [0,0,0]. */
  center?: readonly [number, number, number];
  /** Width, height and depth of the field, in scene units. Default [32,6,32]. */
  size?: readonly [number, number, number];
  /** Integer, independent of gameplay RNG. */
  seed?: number;
}

export interface AtmosphereSnapshot {
  /** World hour wrapped to [0,24). */
  readonly hour: number;
  readonly weather: 'clear' | 'storm';
  /** Sunlight and twilight weights in [0,1]. Twilight also applies at dawn. */
  readonly daylight: number;
  readonly dusk: number;
  /** Active rain instances before clipping. */
  readonly particles: number;
}

/** Supply a scene or an identity level root. Replaces the scene's hemisphere
 * and directional lighting setup. Do not add a second pair of lights.
 * @example
 * const atmosphere = level.own(new Atmosphere(level.root));
 * atmosphere.update(elapsedSeconds, 18, 'storm');
 */
export class Atmosphere {
  constructor(root: Object3D, options?: AtmosphereOptions);
  /** Absolute animation seconds and world hour. The caller owns the clock. */
  update(seconds: number, hour?: number, weather?: 'clear' | 'storm'): this;
  snapshot(): AtmosphereSnapshot;
  dispose(): void;
}
