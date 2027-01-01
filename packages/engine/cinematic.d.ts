import type {
  Camera,
  DirectionalLight,
  Matrix4,
  Scene,
  Texture,
  TideRenderer,
  Vector2,
  Vector3,
  WebGLRenderTarget,
} from '@tide3d/three';

export class DynamicResolution {
  constructor(options?: {
    budgetMs?: number;
    minScale?: number;
    maxScale?: number;
    window?: number;
  });
  readonly budgetMs: number;
  readonly minScale: number;
  readonly maxScale: number;
  readonly window: number;
  readonly scale: number;
  sample(milliseconds: number): number;
}

export class FrameHistory {
  readonly texture: Texture | null;
  render(
    renderer: TideRenderer,
    width: number,
    height: number,
    write: (previous: Texture | null, target: WebGLRenderTarget) => void,
  ): Texture;
  reset(): void;
  dispose(): void;
}
export class HDRPyramid {
  constructor(levels?: number);
  readonly levels: number;
  render(renderer: TideRenderer, source: WebGLRenderTarget, camera: Camera): Texture[];
  dispose(): void;
}

declare abstract class CameraEffect {
  enabled: boolean;
  reset(): void;
  dispose(): void;
}

export class MotionBlurPass extends CameraEffect {
  constructor(options?: { shutter?: number });
  shutter: number;
}
export class TemporalAAPass extends CameraEffect {
  constructor(options?: { historyWeight?: number });
  historyWeight: number;
}
export interface ExposureSettings {
  key: number;
  min: number;
  max: number;
  seconds: number;
}
export interface AutoExposurePass extends ExposureSettings {}
export class AutoExposurePass extends CameraEffect {
  constructor(options?: Partial<ExposureSettings>);
}
export class DirectionalDepth {
  constructor(light: DirectionalLight, size?: number);
  readonly light: DirectionalLight;
  readonly target: WebGLRenderTarget;
  readonly matrix: Matrix4;
  readonly texture: Texture;
  capture(renderer: TideRenderer, scene: Scene): void;
  dispose(): void;
}
export interface VolumeSettings {
  /** Allow a leading fog pass to borrow alpha for linear depth. Requires an opaque depth-writing scene. */
  packDepth?: boolean;
  density: number;
  heightFalloff: number;
  anisotropy: number;
  steps: number;
  resolutionScale: number;
  shadows: boolean;
  maxDistance: number;
  ambient: Vector3;
  local: { min: Vector3; max: Vector3; multiplier: number } | null;
  bias: number;
}
export interface VolumetricFog extends VolumeSettings {}
export class VolumetricFog extends CameraEffect {
  constructor(light: DirectionalLight, options?: Partial<VolumeSettings> & { shadowSize?: number });
  packDepth: boolean;
  readonly depth: DirectionalDepth;
}

export interface FilmSettings {
  balance: Vector3;
  shadows: Vector3;
  highlights: Vector3;
  /** 0 selects AgX and 1 selects ACES. */
  acesMix: number;
  dirtMap: Texture | null;
  dirtStrength: number;
  streak: number;
  sharpen: number;
  aberration: number;
  flare: number;
  sunUV: Vector2;
  vignette: number;
  grain: number;
  exposure: number;
  saturation: number;
  contrast: number;
  lut: Texture | null;
  lutStrength: number;
}
export interface FilmPass extends FilmSettings {}
export class FilmPass extends CameraEffect {
  constructor(options?: Partial<FilmSettings>);
}
export class CameraLayerPass extends CameraEffect {
  constructor(scene: Scene, camera: Camera);
  scene: Scene;
  camera: Camera;
}
export class ReflectionProbe {
  constructor(options?: {
    position?: Vector3;
    halfSize?: Vector3;
    blend?: number;
    size?: number;
    near?: number;
    far?: number;
  });
  position: Vector3;
  halfSize: Vector3;
  blend: number;
  needsUpdate: boolean;
  ensure(renderer: TideRenderer, scene: Scene): void;
  readonly texture: Texture;
  capture(renderer: TideRenderer, scene: Scene): void;
  dispose(): void;
}
export class LocalProbePass extends CameraEffect {
  constructor(probes: readonly ReflectionProbe[], options?: { strength?: number });
  readonly probes: readonly ReflectionProbe[];
  strength: number;
}
export type CinematicPass =
  | LocalProbePass
  | CameraLayerPass
  | FilmPass
  | MotionBlurPass
  | TemporalAAPass
  | AutoExposurePass
  | VolumetricFog;
