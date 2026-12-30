import type {
  Camera,
  Scene,
  TideRenderer,
  Vector2,
  Vector3,
  ShaderMaterial,
  WebGLRenderTarget,
} from '@tide3d/three';
export class RenderPass {
  constructor(scene: Scene, camera: Camera);
  scene: Scene;
  camera: Camera;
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
type Pass = RenderPass | UnrealBloomPass | ShaderPass;
export class EffectComposer {
  constructor(renderer: TideRenderer, target?: WebGLRenderTarget);
  readonly readBuffer: WebGLRenderTarget;
  readonly writeBuffer: WebGLRenderTarget;
  insertPass(pass: Pass, index: number): void;
  removePass(pass: Pass): void;
  renderToScreen: boolean;
  passes: Pass[];
  addPass(pass: Pass): void;
  setSize(w: number, h: number): void;
  render(delta?: number): void;
  dispose(): void;
}
