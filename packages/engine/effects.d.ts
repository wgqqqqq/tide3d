import type {
  Camera,
  ColorRepresentation,
  DirectionalLight,
  HemisphereLight,
  InstancedMesh,
  Object3D,
  Scene,
  Texture,
  TideRenderer,
  Vector3,
} from '@tide3d/three';

export interface StudioLightingOptions {
  /** World center and half-width of the directional shadow box. Defaults to origin and 12. */
  center?: Vector3;
  radius?: number;
  shadows?: boolean;
  /** Borrow a caller-owned equirectangular map. Omit to generate a small studio probe. */
  environment?: Texture;
  /** Linear environment light intensity. Default 0.85. */
  intensity?: number;
}
/** One sun, a hemisphere and a panorama. Do not add a second light pair. */
export class StudioLighting {
  constructor(scene: Scene, options?: StudioLightingOptions);
  readonly sun: DirectionalLight;
  readonly sky: HemisphereLight;
  environmentEnabled: boolean;
  dispose(): void;
}

export interface ParticleEmitterOptions {
  /** Maximum simultaneous instances, 1..8192. Default 128. */
  capacity?: number;
  color?: ColorRepresentation;
  /** Initial radius in root-local units. */
  size?: number;
  /** Radial launch speed. Default 3. */
  speed?: number;
  /** Initial extra vertical velocity. Default 1. */
  lift?: number;
  /** Vertical acceleration. Default -4. */
  gravity?: number;
  /** Seconds alive. Default 1. */
  lifetime?: number;
  /** Continuous births per second. Default 0. */
  rate?: number;
  seed?: number;
}
/** An additive, instanced particle pool. Supply fixed-step seconds. */
export class ParticleEmitter {
  constructor(root: Object3D, options?: ParticleEmitterOptions);
  readonly mesh: InstancedMesh;
  readonly count: number;
  /** Local to the supplied root. Existing particles keep their own positions. */
  readonly position: Vector3;
  rate: number;
  /** Emit at most the remaining capacity and return the actual number. */
  burst(origin?: Vector3, count?: number): number;
  update(delta: number): void;
  clear(): void;
  dispose(): void;
}

export interface ColorGradeOptions {
  /** 0 for grayscale. Default 1. */
  saturation?: number;
  /** Edge attenuation 0..1. Default 0.35. */
  vignette?: number;
}
/** Assign to game.postProcess to grade the world and HUD together. */
export class ColorGrade {
  constructor(options?: ColorGradeOptions);
  enabled: boolean;
  render(renderer: TideRenderer, scene: Scene, camera: Camera): void;
  dispose(): void;
}
