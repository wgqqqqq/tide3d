import { SpriteMaterial } from './index.js';
import type { NodeExpression, NodeInput, UniformNode } from './webgpu.js';

export interface StorageElement extends NodeExpression {
  get x(): NodeExpression;
  set x(value: NodeInput);
  get y(): NodeExpression;
  set y(value: NodeInput);
  get z(): NodeExpression;
  set z(value: NodeInput);
  assign(value: NodeInput): this;
  addAssign(value: NodeInput): this;
  mulAssign(value: NodeInput): this;
}
export interface StorageArray {
  readonly count: number;
  element(index: typeof instanceIndex): StorageElement;
  toAttribute(): NodeExpression;
}
export const instanceIndex: NodeExpression;
export function instancedArray(count: number, type: 'vec3'): StorageArray;
export function If(test: NodeExpression, body: () => void): void;
export interface StorageProgram {
  readonly isGpuKernel: true;
  setName(name: string): this;
}
export function Fn<T extends NodeInput[]>(
  fn: (args: T) => StorageElement,
): (...args: T) => { compute(count: number): StorageProgram };
export function Fn<T extends NodeInput[]>(
  fn: (args: T) => NodeExpression,
): (...args: T) => NodeExpression;
export function Fn<T extends NodeInput[]>(
  fn: (args: T) => void,
): (...args: T) => { compute(count: number): StorageProgram };
export function hash(x: NodeInput): NodeExpression;
export function shapeCircle(): NodeExpression;
export class SpriteNodeMaterial extends SpriteMaterial {
  readonly isSpriteNodeMaterial: true;
  positionNode: NodeExpression;
  scaleNode: UniformNode<number>;
  colorNode: NodeExpression;
  opacityNode: NodeExpression;
}
