/// <reference types="@webgpu/types" />
export * from 'three/src/Three.Core.js';
import type { Camera, Color, ColorRepresentation, Scene, Vector2 } from 'three/src/Three.Core.js';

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
    readonly render: { readonly frame: number; readonly calls: number; readonly triangles: number };
    readonly tide: TideFrameInfo | null;
  };
  outputColorSpace: 'srgb';
  toneMapping: 0;
  readonly shadowMap: { enabled: boolean };
  setAnimationLoop(callback: ((time: number) => void) | null): void;
  setSize(width: number, height: number, updateStyle?: boolean): void;
  getSize(target: Vector2): Vector2;
  getDrawingBufferSize(target: Vector2): Vector2;
  setPixelRatio(value: number): void;
  getPixelRatio(): number;
  setClearColor(value: ColorRepresentation, alpha?: 1): void;
  getClearColor(target: Color): Color;
  render(scene: Scene, camera: Camera): void;
  dispose(): void;
}
export { TideRenderer as WebGLRenderer };
