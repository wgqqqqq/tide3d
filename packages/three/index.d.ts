/// <reference types="@webgpu/types" />
export * from 'three/src/Three.Core.js';
import type {
  Camera,
  Color,
  ColorRepresentation,
  Object3D,
  Vector2,
  Vector4,
} from 'three/src/Three.Core.js';

export interface WebGLRendererParameters {
  canvas?: HTMLCanvasElement;
  antialias?: boolean;
  alpha?: false;
}
export interface TideFrameInfo {
  readonly adapter: string;
  readonly path: string;
  readonly instances: number;
  readonly geometryUploads: number;
  readonly instanceBytes: number;
  readonly visibilityDispatches: number;
}
export class TideRenderer {
  constructor(parameters?: WebGLRendererParameters);
  readonly isTideRenderer: true;
  readonly domElement: HTMLCanvasElement;
  readonly ready: Promise<void>;
  readonly info: {
    autoReset: boolean;
    reset(): void;
    readonly render: {
      readonly frame: number;
      readonly calls: number;
      readonly triangles: number;
      readonly lines: number;
      readonly points: number;
    };
    readonly tide: TideFrameInfo | null;
  };
  outputColorSpace: 'srgb';
  toneMapping: 0;
  readonly shadowMap: { enabled: boolean };
  setAnimationLoop(callback: ((time: number) => void) | null): void;
  setSize(width: number, height: number, updateStyle?: boolean): void;
  getSize(target: Vector2): Vector2;
  setDrawingBufferSize(width: number, height: number, pixelRatio: number): void;
  getDrawingBufferSize(target: Vector2): Vector2;
  getViewport(target: Vector4): Vector4;
  getCurrentViewport(target: Vector4): Vector4;
  /** Only the full logical canvas is supported. */
  setViewport(viewport: Vector4): void;
  setViewport(x: number, y: number, width: number, height: number): void;
  setPixelRatio(value: number): void;
  getPixelRatio(): number;
  getRenderTarget(): null;
  setRenderTarget(target: null, activeCubeFace?: 0, activeMipmapLevel?: 0): void;
  getClearAlpha(): 1;
  setClearAlpha(alpha: 1): void;
  setClearColor(value: ColorRepresentation, alpha?: 1): void;
  getClearColor(target: Color): Color;
  render(scene: Object3D, camera: Camera): void;
  dispose(): void;
}
export { TideRenderer as WebGLRenderer };
