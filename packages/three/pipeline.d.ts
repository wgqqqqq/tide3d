import type { Scene, Camera, TideRenderer, Vector2 } from './index.js';
declare class PassColor {
  readonly scene: Scene;
  readonly camera: Camera;
}
declare class LinearDepth {
  remapClamp(low: number, high: number): LinearDepth;
}
type BlurDirection = number | Vector2 | LinearDepth | null;
declare class GaussianBlur {
  directionNode: BlurDirection;
  sigma: number;
}
export function pass(
  scene: Scene,
  camera: Camera,
): { getTextureNode(): PassColor; getLinearDepthNode(): LinearDepth };
export function gaussianBlur(
  input: PassColor,
  directionNode?: BlurDirection,
  sigma?: number,
): GaussianBlur;
export class RenderPipeline {
  constructor(renderer: TideRenderer, outputNode?: PassColor | GaussianBlur | null);
  outputNode: PassColor | GaussianBlur | null;
  renderer: TideRenderer;
  render(): void;
  dispose(): void;
}
