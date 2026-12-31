import type {
  Camera,
  Mesh,
  SphereGeometry,
  MeshBasicMaterial,
  PerspectiveCamera,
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

export interface SkyDomeOptions {
  zenith?: ColorRepresentation;
  horizon?: ColorRepresentation;
  ground?: ColorRepresentation;
}
/** Camera-relative gradient dome. Call update when moving the camera. */
export class SkyDome {
  constructor(scene: Scene, camera: PerspectiveCamera, options?: SkyDomeOptions);
  readonly mesh: Mesh<SphereGeometry, MeshBasicMaterial>;
  update(camera: PerspectiveCamera): this;
  setColors(
    zenith: ColorRepresentation,
    horizon: ColorRepresentation,
    ground?: ColorRepresentation,
  ): this;
  dispose(): void;
}

export interface PlanarReflectionOptions {
  /** The optional red-channel mask and material normals require an EffectComposer. */
  wetness?: number | null;
  wetMap?: Texture | null;
  roughness?: number;
  distortion?: number;
  width: number;
  depth: number;
  center?: readonly [number, number, number];
  /** Blend weight from 0 to 1. */
  strength?: number;
  /** Reflected view's linear resolution relative to the canvas. Default 0.5. */
  scale?: number;
}
export class PlanarReflection {
  constructor(options: PlanarReflectionOptions);
  capture(
    renderer: TideRenderer,
    scene: Scene,
    camera: PerspectiveCamera,
    width: number,
    height: number,
  ): Texture | null;
  readonly texture: Texture;
  wetness: number | null;
  wetMap: Texture | null;
  roughness: number;
  distortion: number;
  strength: number;
  readonly position: Vector3;
  readonly overlayRoot: Scene;
  enabled: boolean;
  render(renderer: TideRenderer, scene: Scene, camera: PerspectiveCamera): void;
  dispose(): void;
}

export interface BloomOptions {
  samples?: 0 | 1 | 4;
  /** Linear peak channel cutoff. Default 0.7. */
  threshold?: number;
  /** Gaussian width relative to 1% of image height, capped at 10 quarter-size texels. Default 1. */
  radius?: number;
  /** Additive gain. Default 1.1. */
  strength?: number;
}
/** Full-scene 5-pass bloom. Game overlays are composited after the glow. */
export class Bloom {
  constructor(options?: BloomOptions);
  readonly overlayRoot: Scene;
  enabled: boolean;
  threshold: number;
  radius: number;
  strength: number;
  render(renderer: TideRenderer, scene: Scene, camera: Camera): void;
  dispose(): void;
}
