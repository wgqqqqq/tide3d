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
  readonly geometryBytes: number;
  readonly nodesVisited: number;
  /** upload, sync, remove and render calls, excluding stats queries. */
  readonly transferCalls: number;
  /** Array payload bytes for those calls, excluding scalar arguments. */
  readonly transferBytes: number;
  readonly matrixMs: number | null;
  readonly materialSlots: number;
  readonly culled: number;
  readonly verticesSaved: number;
  readonly textureUploads: number;
  readonly textureReuses: number;
  readonly textureBytes: number;
  readonly bakedShaders: number;
  readonly shaderUpdates: number;
  /** Visible objects with custom material hooks not yet evaluated by this backend. */
  readonly customHooks: number;
  readonly independentEmissiveMaps: number;
  readonly vertexAO: number;
  readonly diagnostics?: { readonly skipped: number; readonly simplified: number };
  readonly instanceBytes: number;
  readonly visibilityDispatches: number;
}
export class TideRenderer {
  constructor(parameters?: WebGLRendererParameters);
  readonly isTideRenderer: true;
  diagnostics: boolean;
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
  /** Only renderbuffer sample queries are available. There is no underlying GL context. */
  getContext(): Readonly<
    Pick<
      WebGL2RenderingContext,
      'RENDERBUFFER' | 'SAMPLES' | 'SRGB8_ALPHA8' | 'RGBA8' | 'DEPTH_COMPONENT24'
    > & {
      getInternalformatParameter(target: number, format: number, pname: number): Int32Array;
    }
  >;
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
