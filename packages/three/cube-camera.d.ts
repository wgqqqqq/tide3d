import type {
  Object3D,
  Scene,
  CubeTexture,
  WebGLRenderTarget,
  PerspectiveCamera,
  HalfFloatType,
  UnsignedByteType,
} from 'three/src/Three.Core.js';
import type { TideRenderer } from './index.js';
export class WebGLCubeRenderTarget extends WebGLRenderTarget {
  constructor(
    size?: number,
    options?: {
      depthBuffer?: boolean;
      samples?: 0 | 1;
      type?: typeof HalfFloatType | typeof UnsignedByteType;
    },
  );
  readonly isWebGLCubeRenderTarget: true;
  get texture(): CubeTexture;
}
export class CubeCamera extends Object3D {
  constructor(near: number, far: number, renderTarget: WebGLCubeRenderTarget);
  children: PerspectiveCamera[];
  renderTarget: WebGLCubeRenderTarget;
  activeMipmapLevel: number;
  update(renderer: TideRenderer, scene: Scene): void;
}
