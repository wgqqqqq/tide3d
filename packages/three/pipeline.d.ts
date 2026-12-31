import type { Scene, Camera, Texture, TideRenderer, Vector2, WebGLRenderTarget } from './index.js';
import type { NodeExpression, UniformNode } from './webgpu.js';
interface TextureSample extends NodeExpression {
  readonly rg: NodeExpression;
}
interface PassColor extends TextureSample {
  readonly scene: Scene;
  readonly camera: Camera;
  sample(uv: NodeExpression): TextureSample;
}
interface ScenePass {
  readonly scene: Scene;
  readonly camera: Camera;
  transparent: boolean;
  contextNode: NodeExpression | null;
  needsUpdate?: boolean;
  setMRT(outputs: ReturnType<typeof mrt>): void;
  getTexture(channel?: string): {
    type?: number;
    format?: number;
    minFilter?: number;
    magFilter?: number;
  };
  getTextureNode(channel?: string): PassColor;
  getLinearDepthNode(): LinearDepth;
}
interface ReflectionTexture extends NodeExpression {
  readonly aaa: NodeExpression;
  sample(uv: NodeExpression): this;
}
interface Reflection extends NodeExpression {
  quality: UniformNode<number>;
  intensity: UniformNode<number>;
  maxDistance: UniformNode<number>;
  thickness: UniformNode<number>;
  blurQuality: 1 | 2 | 3;
  binaryRefine: boolean;
  temporal: boolean;
  getTextureNode(): ReflectionTexture;
  getBlurredTextureNode(width?: NodeExpression): ReflectionTexture;
}
export const normalView: NodeExpression,
  roughness: NodeExpression,
  metalness: NodeExpression,
  velocity: NodeExpression,
  velocityViewZ: NodeExpression,
  screenUV: NodeExpression;
export function sample(generator: (uv: NodeExpression) => NodeExpression): NodeExpression;
export function packNormalToOctahedral(n: NodeExpression): NodeExpression;
export function unpackOctahedralToNormal(n: NodeExpression): NodeExpression;
export function packNormalToRGB(n: NodeExpression): NodeExpression;
export function colorSpaceToWorking(n: NodeExpression, space: string): NodeExpression;
export function mrt(channels: Record<string, NodeExpression>): {
  isMRT: true;
  channels: Record<string, NodeExpression>;
};
export function reprojectedBeauty(beauty: ScenePass, pre: ScenePass): NodeExpression;
export function builtinIndirectSpecularContext(reflection: NodeExpression): NodeExpression;
export function smaa(input: PassColor | Reflection | ReflectionTexture): NodeExpression;
export function ssr(input: ScenePass): Reflection;
export function ssr(
  input: NodeExpression,
  depth: PassColor,
  normal: NodeExpression,
  options: { camera: Camera; metalnessNode: NodeExpression; binaryRefine?: boolean },
): Reflection;
declare class LinearDepth {
  remapClamp(low: number, high: number): LinearDepth;
}
type BlurDirection = number | Vector2 | LinearDepth | null;
declare class GaussianBlur {
  directionNode: BlurDirection;
  sigma: number;
}
export function pass(scene: Scene, camera: Camera): ScenePass;
export function gaussianBlur(
  input: PassColor,
  directionNode?: BlurDirection,
  sigma?: number,
): GaussianBlur;
export class RenderPipeline {
  constructor(
    renderer: TideRenderer,
    outputNode?: ScenePass | NodeExpression | GaussianBlur | null,
  );
  outputNode: ScenePass | NodeExpression | GaussianBlur | null;
  renderer: TideRenderer;
  needsUpdate?: boolean;
  readonly info: {
    readonly reflection: 'current-frame' | 'camera-reprojection' | 'object-reprojection' | null;
    readonly motionDraws: number;
    readonly motionFallback: boolean;
    readonly antialias: 'spatial-edge' | null;
  };
  resetHistory(): void;
  render(): void;
  /** Writes linear HDR. Borrow these opaque camera textures only for the current frame. */
  renderSSRToTarget(
    target: WebGLRenderTarget,
    scene: Scene,
    camera: Camera,
  ): { depth: Texture; normalMaterial: Texture };
  dispose(): void;
}
