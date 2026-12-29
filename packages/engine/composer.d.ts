import type { Camera, Scene, TideRenderer, Vector2 } from '@tide3d/three';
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
  strength: number;
  radius: number;
  setSize(w: number, h: number): void;
  dispose(): void;
}
export class OutputPass {
  enabled: boolean;
  dispose(): void;
}
type Pass = RenderPass | UnrealBloomPass | OutputPass;
export class EffectComposer {
  constructor(renderer: TideRenderer);
  renderToScreen: boolean;
  passes: Pass[];
  addPass(pass: Pass): void;
  setSize(w: number, h: number): void;
  render(delta?: number): void;
  dispose(): void;
}
