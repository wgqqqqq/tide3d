import type {
  Camera,
  Scene,
  TideRenderer,
  Vector2,
  Vector3,
  ShaderMaterial,
  WebGLRenderTarget,
} from '@tide3d/three';
import type { RenderPipeline } from '@tide3d/three/webgpu';
import type { ColorGrade, PlanarReflection } from './effects.js';
import type { CinematicPass, DynamicResolution } from './cinematic.js';
export * from './cinematic.js';
export class RenderPass {
  constructor(scene: Scene, camera: Camera);
  scene: Scene;
  camera: Camera;
  /** Optional caller-owned SSR composite for this camera and renderer. */
  pipeline: RenderPipeline | null;
  planarReflection: PlanarReflection | null;
  enabled: boolean;
  dispose(): void;
}
export class UnrealBloomPass {
  constructor(resolution?: Vector2, strength?: number, radius?: number, threshold?: number);
  enabled: boolean;
  threshold: number;
  resolution: Vector2;
  bloomTintColors: Vector3[];
  strength: number;
  radius: number;
  setSize(w: number, h: number): void;
  dispose(): void;
}
export class ShaderPass {
  constructor(
    shader:
      | ShaderMaterial
      | {
          uniforms: ShaderMaterial['uniforms'];
          vertexShader?: string;
          fragmentShader: string;
          defines?: Record<string, unknown>;
        },
    textureID?: string,
  );
  enabled: boolean;
  textureID: string;
  material: ShaderMaterial;
  uniforms: ShaderMaterial['uniforms'];
  dispose(): void;
}
export class FXAAPass extends ShaderPass {
  constructor();
  setSize(w: number, h: number): void;
}
export class GTAOPass {
  enabled: boolean;
  radius: number;
  scale: number;
  thickness: number;
  dispose(): void;
  constructor(
    scene: Scene,
    camera: Camera,
    params?: { radius?: number; thickness?: number; scale?: number },
  );
}
export class BokehPass extends ShaderPass {
  constructor(
    scene: Scene,
    camera: Camera,
    params?: { focus?: number; aperture?: number; maxblur?: number },
  );
}
export class AfterimagePass extends ShaderPass {
  constructor(damp?: number);
  damp: number;
  setSize(w: number, h: number): void;
  reset(): void;
  disposeHistory(): void;
}
export class OutputPass extends ShaderPass {
  constructor();
  enabled: boolean;
  dispose(): void;
}
type Pass =
  | CinematicPass
  | RenderPass
  | UnrealBloomPass
  | ShaderPass
  | GTAOPass
  | PlanarReflection
  | ColorGrade;
export class EffectComposer {
  constructor(renderer: TideRenderer, target?: WebGLRenderTarget);
  readonly readBuffer: WebGLRenderTarget;
  readonly writeBuffer: WebGLRenderTarget;
  insertPass(pass: Pass, index: number): void;
  removePass(pass: Pass): void;
  renderToScreen: boolean;
  dynamicResolution: DynamicResolution | null;
  readonly motionFallback: boolean;
  resetHistory(): void;
  passes: Pass[];
  addPass(pass: Pass): void;
  setSize(w: number, h: number): void;
  render(delta?: number): void;
  dispose(): void;
}
