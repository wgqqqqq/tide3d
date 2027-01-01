export * from './index.js';
export { WebGLRenderTarget as RenderTarget } from './index.js';
import {
  TideRenderer,
  MeshBasicMaterial,
  MeshStandardMaterial,
  MeshPhongMaterial,
  MeshPhysicalMaterial,
  type Camera,
  type Object3D,
  type MeshPhysicalMaterialParameters,
  type MeshBasicMaterialParameters,
  type MeshStandardMaterialParameters,
  type MeshPhongMaterialParameters,
  type ColorRepresentation,
  Color,
  Material,
  Texture,
  Vector2,
  Vector3,
  Vector4,
} from './index.js';
export class WebGPURenderer extends TideRenderer {
  readonly isWebGPURenderer: true;
  init(): Promise<void>;
  lighting?: DynamicLighting;
}
export class DynamicLighting {
  readonly isDynamicLighting: true;
  readonly maxLights: 64;
}
export class WebGLNodesHandler {
  readonly isWebGLNodesHandler: true;
}
type NodeValue = number | Color | Vector2 | Vector3 | Vector4;
export type NodeInput = NodeValue | NodeExpression;
export interface NodeExpression {
  readonly x: NodeExpression;
  readonly y: NodeExpression;
  readonly z: NodeExpression;
  readonly w: NodeExpression;
  readonly r: NodeExpression;
  readonly g: NodeExpression;
  readonly b: NodeExpression;
  readonly a: NodeExpression;
  readonly xy: NodeExpression;
  readonly xz: NodeExpression;
  readonly yz: NodeExpression;
  readonly zw: NodeExpression;
  readonly xxx: NodeExpression;
  readonly yyy: NodeExpression;
  readonly zzz: NodeExpression;
  readonly xyz: NodeExpression;
  readonly rgb: NodeExpression;
  readonly rgba: NodeExpression;
  add(value: NodeInput): NodeExpression;
  sub(value: NodeInput): NodeExpression;
  mul(value: NodeInput): NodeExpression;
  div(value: NodeInput): NodeExpression;
  mod(value: NodeInput): NodeExpression;
  greaterThan(value: NodeInput): NodeExpression;
  lessThan(value: NodeInput): NodeExpression;
  greaterThanEqual(value: NodeInput): NodeExpression;
  lessThanEqual(value: NodeInput): NodeExpression;
  equal(value: NodeInput): NodeExpression;
  notEqual(value: NodeInput): NodeExpression;
  all(): NodeExpression;
  any(): NodeExpression;
  atan(x?: NodeInput): NodeExpression;
  and(value: NodeInput): NodeExpression;
  or(value: NodeInput): NodeExpression;
  not(): NodeExpression;
  select(yes: NodeInput, no: NodeInput): NodeExpression;
  distance(value: NodeInput): NodeExpression;
  dot(value: NodeInput): NodeExpression;
  min(value: NodeInput): NodeExpression;
  max(value: NodeInput): NodeExpression;
  pow(value: NodeInput): NodeExpression;
  negate(): NodeExpression;
  abs(): NodeExpression;
  fract(): NodeExpression;
  floor(): NodeExpression;
  ceil(): NodeExpression;
  sqrt(): NodeExpression;
  pow2(): NodeExpression;
  length(): NodeExpression;
  saturate(): NodeExpression;
  mix(a: NodeInput, b: NodeInput): NodeExpression;
  step(edge: NodeInput): NodeExpression;
  sin(): NodeExpression;
  cos(): NodeExpression;
  normalize(): NodeExpression;
  oneMinus(): NodeExpression;
  clamp(low?: NodeInput, high?: NodeInput): NodeExpression;
  smoothstep(low: NodeInput, high: NodeInput): NodeExpression;
  remap(low: NodeInput, high: NodeInput, start?: NodeInput, end?: NodeInput): NodeExpression;
  remapClamp(low: NodeInput, high: NodeInput, start?: NodeInput, end?: NodeInput): NodeExpression;
  toVar(): LocalNode;
  toInspector(name: string, preview?: (input: this) => unknown): this;
}
interface WritableNode extends NodeExpression {
  assign(value: NodeInput): NodeExpression;
  addAssign(value: NodeInput): NodeExpression;
  mulAssign(value: NodeInput): NodeExpression;
}
export interface LocalNode extends WritableNode {
  readonly x: WritableNode;
  readonly y: WritableNode;
  readonly z: WritableNode;
  readonly w: WritableNode;
  readonly r: WritableNode;
  readonly g: WritableNode;
  readonly b: WritableNode;
  readonly a: WritableNode;
  readonly xy: WritableNode;
  readonly xz: WritableNode;
  readonly yz: WritableNode;
  readonly zw: WritableNode;
  readonly rgb: WritableNode;
  readonly rgba: WritableNode;
  readonly xyz: WritableNode;
}
export interface UniformNode<T> extends NodeExpression {
  value: T;
}
export function uniform(value: number | UniformNode<number>): UniformNode<number>;
export function uniform<T extends NodeValue>(value: T | UniformNode<T>): UniformNode<T>;
export function color(value?: ColorRepresentation): UniformNode<Color>;
export function color(red: number, green: number, blue: number): UniformNode<Color>;
export function texture(map: Texture, coord?: NodeInput): NodeExpression;
export const cameraPosition: NodeExpression;
export const positionLocal: NodeExpression;
export function mx_fractal_noise_float(
  position?: NodeInput,
  octaves?: number,
  lacunarity?: NodeInput,
  diminish?: NodeInput,
  amplitude?: NodeInput,
): NodeExpression;
export function mx_fractal_noise_vec3(
  position?: NodeInput,
  octaves?: number,
  lacunarity?: NodeInput,
  diminish?: NodeInput,
  amplitude?: NodeInput,
): NodeExpression;
export const positionWorld: NodeExpression;
export const normalWorldGeometry: NodeExpression;
export const time: NodeExpression;
export const output: LocalNode;
export const frontFacing: NodeExpression;
export const PI: NodeExpression;
export const TWO_PI: NodeExpression;
export function atan(y: NodeInput, x?: NodeInput): NodeExpression;
export function equal(a: NodeInput, b: NodeInput): NodeExpression;
export function notEqual(a: NodeInput, b: NodeInput): NodeExpression;
export function lessThan(a: NodeInput, b: NodeInput): NodeExpression;
export function greaterThan(a: NodeInput, b: NodeInput): NodeExpression;
export function lessThanEqual(a: NodeInput, b: NodeInput): NodeExpression;
export function greaterThanEqual(a: NodeInput, b: NodeInput): NodeExpression;
export function all(value: NodeInput): NodeExpression;
export function any(value: NodeInput): NodeExpression;
export function select(test: NodeInput, yes: NodeInput, no: NodeInput): NodeExpression;
export function uv(): NodeExpression;
export function float(x?: NodeInput): NodeExpression;
export function vec2(...args: NodeInput[]): NodeExpression;
export function vec3(...args: NodeInput[]): NodeExpression;
export function vec4(...args: NodeInput[]): NodeExpression;
export function sin(value: NodeInput): NodeExpression;
export function cos(value: NodeInput): NodeExpression;
export function abs(value: NodeInput): NodeExpression;
export function fract(value: NodeInput): NodeExpression;
export function floor(value: NodeInput): NodeExpression;
export function ceil(value: NodeInput): NodeExpression;
export function sqrt(value: NodeInput): NodeExpression;
export function pow2(value: NodeInput): NodeExpression;
export function dot(a: NodeInput, b: NodeInput): NodeExpression;
export function length(value: NodeInput): NodeExpression;
export function clamp(value: NodeInput, low?: NodeInput, high?: NodeInput): NodeExpression;
export function saturate(value: NodeInput): NodeExpression;
export function normalize(value: NodeInput): NodeExpression;
export function min(a: NodeInput, b: NodeInput): NodeExpression;
export function max(a: NodeInput, b: NodeInput): NodeExpression;
export function mix(a: NodeInput, b: NodeInput, weight: NodeInput): NodeExpression;
export function step(edge: NodeInput, value: NodeInput): NodeExpression;
export function smoothstep(low: NodeInput, high: NodeInput, value: NodeInput): NodeExpression;
export function oscSine(phase?: NodeInput): NodeExpression;
export function range(min: NodeInput, max: NodeInput): NodeExpression;
export function normalMap(input: NodeInput, scale?: NodeInput): NodeExpression;
export function bumpMap(height: NodeInput, strength?: NodeInput): NodeExpression;
export function hue(color: NodeInput, angle?: NodeInput): NodeExpression;
export function saturation(color: NodeInput, amount?: NodeInput): NodeExpression;
interface ColorSlots {
  maskNode: NodeExpression | null;
  maskShadowNode: NodeExpression | null;
  colorNode: NodeExpression | null;
  opacityNode: NodeExpression | null;
  outputNode: NodeExpression | null;
}
interface NormalSlots extends ColorSlots {
  receivedShadowPositionNode: NodeExpression | null;
  normalNode: NodeExpression | null;
}
interface VertexSlots {
  positionNode: NodeExpression | null;
}
interface SurfaceSlots extends NormalSlots, VertexSlots {
  worldNormalNode: NodeExpression | null;
  emissiveNode: NodeExpression | null;
  directGainNode: NodeExpression | null;
  planarReflectionNode: NodeExpression | null;
  indirectGainNode: NodeExpression | null;
  roughnessNode: NodeExpression | null;
  metalnessNode: NodeExpression | null;
}
export interface MeshBasicNodeMaterial extends ColorSlots, VertexSlots {}
export class MeshBasicNodeMaterial extends MeshBasicMaterial {
  readonly isMeshBasicNodeMaterial: true;
  constructor(params?: MeshBasicMaterialParameters & Partial<ColorSlots & VertexSlots>);
}
export interface MeshPhongNodeMaterial extends NormalSlots {}
export class MeshPhongNodeMaterial extends MeshPhongMaterial {
  readonly isMeshPhongNodeMaterial: true;
  constructor(params?: MeshPhongMaterialParameters & Partial<NormalSlots>);
}
export interface MeshStandardNodeMaterial extends SurfaceSlots {}
export class MeshStandardNodeMaterial extends MeshStandardMaterial {
  readonly isMeshStandardNodeMaterial: true;
  constructor(params?: MeshStandardMaterialParameters & Partial<SurfaceSlots>);
}
export interface MeshPhysicalNodeMaterial extends SurfaceSlots {}
export class MeshPhysicalNodeMaterial extends MeshPhysicalMaterial {
  readonly isMeshPhysicalNodeMaterial: true;
  constructor(params?: MeshPhysicalMaterialParameters & Partial<SurfaceSlots>);
}
export class DirectRenderPipeline {
  readonly isDirectRenderPipeline: true;
  renderer: WebGPURenderer;
  outputNode: NodeExpression;
  constructor(renderer: WebGPURenderer, outputNode?: NodeExpression);
  render(scene: Object3D, camera: Camera): void;
  dispose(): void;
}
export class QuadMesh {
  constructor(material: Material);
  name?: string;
  material: Material;
  render(renderer: TideRenderer): void;
  dispose(): void;
}

export { BundleGroup, MeshToonNodeMaterial } from './node-groups.js';

export * from './pipeline.js';
export interface Conditional {
  ElseIf(test: NodeExpression, body: () => void): Conditional;
  Else(body: () => void): void;
}
export function If(test: NodeExpression, body: () => void): Conditional;
interface SwitchChain {
  Case(first: NodeInput, ...rest: [...NodeInput[], () => void]): SwitchChain;
  Default(body: () => void): void;
}
export function Switch(value: NodeInput): Pick<SwitchChain, 'Case'>;
export interface LoopRange<Name extends string = 'i'> {
  name?: Name;
  start?: number;
  end?: number;
  type?: 'int' | 'float';
  condition?: '<' | '<=' | '>' | '>=';
  update?: number;
}
export function Loop<Name extends string = 'i'>(
  range: number | LoopRange<Name>,
  body: (index: Record<Name, NodeExpression>) => void,
): void;
export function Break(): void;
export function Continue(): void;
export * from './compute-nodes.js';
