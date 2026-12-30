export * from './index.js';
export { WebGLRenderTarget as RenderTarget } from './index.js';
import { TideRenderer, MeshBasicMaterial, Material, Texture, Vector2 } from './index.js';
export class WebGPURenderer extends TideRenderer {
  readonly isWebGPURenderer: true;
  init(): Promise<void>;
  lighting?: DynamicLighting;
}
export class DynamicLighting {
  readonly maxLights: number;
}
interface ColorExpression {
  readonly x: ColorExpression;
  readonly y: ColorExpression;
  readonly rgb: ColorExpression;
  oneMinus(): ColorExpression;
  toInspector(name: string): this;
}
export function texture(map: Texture): ColorExpression;
export function uniform<T extends number | Vector2>(value: T): ColorExpression & { value: T };
export function hue(color: ColorExpression, angle?: number | ColorExpression): ColorExpression;
export function saturation(
  color: ColorExpression,
  amount?: number | ColorExpression,
): ColorExpression;
export class MeshBasicNodeMaterial extends MeshBasicMaterial {
  colorNode?: ColorExpression | null;
}
export class QuadMesh {
  constructor(material: Material);
  name?: string;
  material: Material;
  render(renderer: TideRenderer): void;
  dispose(): void;
}
