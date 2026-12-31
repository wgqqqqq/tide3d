/// <reference types="@webgpu/types" />
export * from 'three/src/Three.Core.js';
import type {
  Camera,
  Color,
  ColorRepresentation,
  Object3D,
  Material,
  Vector2,
  Vector4,
  WebGLRenderTarget,
} from 'three/src/Three.Core.js';

export { CubeCamera, WebGLCubeRenderTarget } from './cube-camera.js';
export function setShadowFilter(light: import('three/src/Three.Core.js').DirectionalLight, filter: 'pcf' | 'pcss'): void;
export interface PrefilteredEnvironment {
  texture: import('three/src/Three.Core.js').Texture;
  width: number;
  height: number;
  dispose(): void;
}
export class PMREMGenerator {
  constructor(renderer: TideRenderer);
  compileCubemapShader(): void;
  compileEquirectangularShader(): void;
  fromCubemap(cube: import('three/src/Three.Core.js').CubeTexture): PrefilteredEnvironment;
  fromEquirectangular(map: import('three/src/Three.Core.js').Texture): PrefilteredEnvironment;
  fromScene(
    scene: import('three/src/Three.Core.js').Scene | import('./daylight.js').Sky,
    sigma?: number,
    near?: number,
    far?: number,
    options?: { position?: import('three/src/Three.Core.js').Vector3 },
  ): PrefilteredEnvironment;
  dispose(): void;
}

export type TransformValue = number | TransformScalar;
export interface TransformScalar {
  add(n: TransformValue): TransformScalar;
  sub(n: TransformValue): TransformScalar;
  mul(n: TransformValue): TransformScalar;
  div(n: TransformValue): TransformScalar;
  min(n: TransformValue): TransformScalar;
  max(n: TransformValue): TransformScalar;
  sin(): TransformScalar;
  cos(): TransformScalar;
  neg(): TransformScalar;
  abs(): TransformScalar;
  sqrt(): TransformScalar;
}
type TransformAxes = Partial<Record<'x' | 'y' | 'z', TransformValue>>;
export class SceneBehavior {
  constructor(
    build: (scope: {
      time: TransformScalar;
      input(name: string): TransformScalar;
      /** Own the full local pose until disposal. Omitted axes keep their initial values. */
      transform(
        node: Object3D,
        channels: { position?: TransformAxes; rotation?: TransformAxes; scale?: TransformAxes },
      ): void;
      bind<K extends string>(target: Record<K, number>, key: K, expression: TransformValue): void;
    }) => void,
  );
  readonly backend: 'rust';
  /** Scalar nodes evaluated by the last successful update. */
  readonly evaluatedNodes: number;
  /** Number of local transforms currently owned by Rust on this host. */
  readonly directPoses: number;
  /** Changed channels retained in Rust by the last successful update. */
  readonly directChanges: number;
  /** Lifetime number of native snapshots requested by JS, including disposal. */
  readonly poseReads: number;
  /** Publish changed properties synchronously and return their count. */
  update(time: number, inputs?: Readonly<Record<string, number>>): number;
  dispose(): void;
}

type TransformTriple = readonly [TransformValue, TransformValue, TransformValue];
export class TransformBatch {
  constructor(
    build: (inputs: { time: TransformScalar; attribute(name: string): TransformScalar }) => {
      position?: TransformTriple;
      rotation?: TransformTriple;
      order?: 'XYZ' | 'YXZ' | 'ZXY' | 'ZYX' | 'YZX' | 'XZY';
      scale?: TransformTriple | TransformValue;
    },
  );
  time: number;
  bind(
    mesh: import('three/src/Three.Core.js').InstancedMesh,
    attributes?: Record<string, number | ArrayLike<number>>,
  ): this;
  unbind(mesh: import('three/src/Three.Core.js').InstancedMesh): void;
  dispose(): void;
}

export class PointIndex2D {
  /** Snapshot packed XY pairs. Results index the original point order. */
  constructor(points: Float64Array);
  readonly isNative: boolean;
  nearest(x: number, y: number): number;
  nearestBatch(xy: Float64Array): Uint32Array;
  within(x: number, y: number, radius: number): Uint32Array;
}

export function heightfieldGeometry(
  width: number,
  depth: number,
  options?: {
    segments?: number;
    origin?: readonly [number, number];
    heights?: Float32Array;
    road?: { points: Float32Array; width: number; shoulder?: number };
    seed?: number;
    amplitude?: number;
    frequency?: number;
    octaves?: number;
  },
): import('three/src/Three.Core.js').BufferGeometry;
export function geometryStats(): {
  transforms: number;
  transformedVertices: number;
  transformMilliseconds: number;
  heightfields: number;
  roadSegments: number;
  roadVertices: number;
  heightfieldVertices: number;
  heightfieldMilliseconds: number;
  generated: number;
  generatedVertices: number;
  generationMilliseconds: number;
  normals: number;
  boxes: number;
  spheres: number;
  vertices: number;
  milliseconds: number;
};

export interface WebGLRendererParameters {
  canvas?: HTMLCanvasElement;
  antialias?: boolean;
  /** 4 enables MSAA. 1 forces a single sample. 0 follows antialias (default false). */
  samples?: 0 | 1 | 4;
  alpha?: false;
  /** Accepted as a hint. Device selection is host controlled. */
  powerPreference?: 'high-performance' | 'low-power' | 'default';
}
export interface CompileOptions {
  /** Warm dormant Object3D subtrees and out-of-frustum meshes. Keep light and material visibility. */
  includeInvisible?: boolean;
}
/** Live host draw buffers and registered image handles, including inactive geometry. */
export interface TideResidency {
  readonly batches: number;
  /** Resident draws with nonempty instance streams, before GPU culling. */
  readonly activeBatches: number;
  /** Vertex and index buffer capacities across every LOD. */
  readonly geometryBytes: number;
  /** Source instance buffer capacities. Excludes visibility and producer scratch. */
  readonly instanceBytes: number;
  /** Explicitly removed draws and geometry bytes since renderer initialization or clear. */
  readonly releasedBatches: number;
  readonly releasedGeometryBytes: number;
  /** Number of registered base and auxiliary image handles. */
  readonly baseImages: number;
  readonly surfaceImages: number;
}
export interface TideFrameInfo {
  /** Main WebGPU view only. Native hosts sample this after submission. */
  readonly rasterPipelineCreations?: number;
  readonly rasterPipelineCount?: number;
  readonly shaderPolicy?: 'strict' | 'legacy';
  /** Lit camera attachment handle. Zero is the main view. */
  readonly cameraTarget?: number;
  /** Actual color attachment sample count, before any fullscreen display pass. */
  readonly samples: 1 | 4;
  readonly sampleOrigin?: 'top-left' | 'bottom-left';
  /** Number of submitted objects using hardware alpha-to-coverage. */
  readonly alphaToCoverage: number;
  /** Screen-space meshes submitted separately from world extraction. */
  readonly overlayMeshes?: number;
  /** Shader-driven points and lines omitted by the opt-in skip policy. */
  readonly skippedShaderPrimitives?: number;
  readonly adapter: string;
  readonly path: string;
  readonly instances: number;
  readonly geometryUploads: number;
  readonly geometryBytes: number;
  readonly geometryCacheHits: number;
  readonly geometryCacheEvictions: number;
  readonly geometryCacheBatches: number;
  readonly geometryCacheBytes: number;
  readonly nodesVisited: number;
  readonly extractionPasses: number;
  readonly extractionReuses: number;
  readonly extractionCandidates: number;
  readonly extractionEdits: number;
  readonly extractionBytes: number;
  /** Layer masks updated on the native scene index. */
  readonly extractionLayerEdits: number;
  /** Native candidates mapped back to JS references on this draw. */
  readonly extractionMapped: number;
  /** Ordered insertions and removals delivered by native candidate deltas. */
  readonly extractionChanges: number;
  /** Ordinary mesh inputs enrolled into a new native layout. */
  readonly frameCaptured: number;
  /** Members validated in Rust against live transforms and frusta. */
  readonly frameTests: number;
  /** Members reclassified after visibility or winding changes in a retained frame. */
  readonly frameChanges: number;
  /** Candidate insertions and removals applied to a validated frame layout. */
  readonly frameCandidateChanges: number;
  /** Members moved to live classification after a tint or emissive edit. */
  readonly frameLiveChanges: number;
  /** Layouts discarded after a material, geometry or draw property change. */
  readonly frameInputInvalidations: number;
  /** Layouts discarded after the scene tree was rebound. */
  readonly frameTopologyInvalidations: number;
  /** Retained frame validations that required full classification. */
  readonly frameFallbacks: number;
  /** Objects skipped by the JS classification loop this frame. */
  readonly frameReused: number;
  /** Complete guarded batches and their instances with reusable geometry state. */
  readonly framePreparedBatches: number;
  readonly framePreparedInstances: number;
  /** Native camera preparation and directional shadow matrix reuse. */
  readonly viewNative?: number;
  readonly shadowReuses?: number;
  /** World candidates entering JS classification, excluding sky and overlays. */
  readonly frameScanned: number;
  /** Plane, membership and change bytes exchanged for native layout validation. */
  readonly frameBytes: number;
  readonly materialVariants: number;
  readonly materialReused: number;
  /** Distinct built-ins accepted by the texture-free validation path. */
  readonly simpleMaterials: number;
  /** Draw batches reusing the static vertex layout and upload. */
  readonly geometryReused: number;
  readonly materialEdits: number;
  readonly materialBytes: number;
  /** Includes geometry, index, palette, instance, removal and render calls, excluding stats queries. */
  readonly transferCalls: number;
  /** Array payload bytes for those calls, excluding scalar arguments. */
  readonly transferBytes: number;
  /** All batches and visible instances borrowed from a bound Rust simulation. */
  readonly boundBatches: number;
  readonly boundInstances: number;
  /** Batches and visible instances sourced directly from Rust regional networks. */
  readonly regionBatches: number;
  readonly regionInstances: number;
  readonly matrixMs: number | null;
  readonly batchMs: number | null;
  readonly syncMs: number | null;
  readonly submitMs: number | null;
  readonly matrixPath: 'rust' | 'js' | 'manual';
  readonly matrixNodes: number;
  readonly matrixUpdates: number;
  readonly matrixBytes: number;
  readonly matrixCalls: number;
  readonly matrixNativeScan: boolean;
  readonly matrixSkins: number;
  readonly matrixEdits: number;
  /** Matrix elements compared in the native tree and during publication. */
  readonly matrixChecks: number;
  /** JS matrix elements read back by native transform synchronization. */
  readonly matrixReads: number;
  /** Private matrix elements deferred on this scene tree update. */
  readonly matrixDeferred: number;
  /** Elements published on demand since the last tree report. */
  readonly matrixFlushed: number;
  /** Local matrix bytes copied in bulk from the Wasm behavior graph in this pass. */
  readonly poseMatrixBytes: number;
  /** Local transforms consumed from retained Rust behavior poses. */
  readonly poseResolved: number;
  /** Changed pose slots on native, or local matrices restored during Web traversal. */
  readonly poseChanged: number;
  readonly matrixVisited: number;
  readonly worldBatches: number;
  /** Persistent native draw groups retained this frame. */
  readonly worldRetained: number;
  /** Native draw groups rebuilt this frame. */
  readonly worldRebuilds: number;
  /** Objects whose classification was reused this frame. */
  readonly worldClassified: number;
  readonly worldInstances: number;
  readonly worldSkipped: number;
  /** Instance rows resolved by object ID or through a persistent transform-slot index. */
  readonly worldResolved: number;
  readonly worldIndexed: number;
  /** JS to Rust ordinary instance stream only, including packet headers. */
  readonly worldBytes: number;
  /** Ordinary scene draws only. Counts requested matrix rows before any fallback. */
  readonly worldPatchRows?: number;
  readonly membershipChecks?: number;
  readonly membershipHits?: number;
  readonly nativePoints: number;
  readonly nativeQuadBytes: number;
  readonly nativePointBytes: number;
  readonly passDraws: number;
  readonly passEdits: number;
  readonly passCameraReuses?: number;
  readonly passNativeMatrices?: number;
  readonly passFrustumSkips?: number;
  readonly passBytes: number;
  readonly passExpandedBytes: number;
  readonly matrixScanned: number;
  readonly matrixRetained: number;
  readonly matrixIdlePasses: number;
  readonly matrixSparsePasses: number;
  readonly matrixBitsetPasses: number;
  readonly matrixFullPasses: number;
  readonly renderWorldTests: number;
  readonly renderWorldEdits: number;
  readonly renderWorldTransforms: number;
  readonly renderWorldFallbacks: number;
  readonly imageUploadBytes: number;
  readonly matrixWrites: number;
  readonly nativeCullTests: number;
  readonly nativeCulled: number;
  readonly nativeCullBytes: number;
  readonly canvasUploadBytes: number;
  readonly matrixFallbacks: number;
  /** Visible node graphs evaluated through the scene material or custom shader path. */
  readonly nodeSurfaceMeshes: number;
  readonly nodeProgramMeshes: number;
  readonly nodeShaderMeshes: number;
  readonly gpuShaderBatches: number;
  readonly gpuShaderUpdates: number;
  readonly packedBatches: number;
  readonly packedVertices: number;
  readonly gpuSkins: number;
  readonly nativeBones: number;
  readonly nativePoseBytes: number;
  readonly poseUpdates: number;
  readonly poseBytes: number;
  readonly indexUpdates: number;
  readonly indexBytes: number;
  readonly materialSlots: number;
  readonly culled: number;
  readonly verticesSaved: number;
  /** Visible batches using standard roughness, metalness or normal textures. */
  readonly surfaceBatches: number;
  readonly surfaceEdits: number;
  /** Surface map references awaiting image data this frame. */
  readonly pendingSurfaceMaps: number;
  readonly textureUploads: number;
  /** Partial texture transfers, included in the overall texture traffic. */
  readonly texturePatchUploads: number;
  readonly texturePatchBytes: number;
  readonly textureReuses: number;
  readonly textureBytes: number;
  readonly bakedShaders: number;
  readonly shaderUpdates: number;
  /** Visible objects with custom material hooks not yet evaluated by this backend. */
  readonly customHooks: number;
  readonly physicalApproximations: number;
  /** Double-sided transparent draws split into a back/front pair, before GPU visibility. */
  readonly transparentDoublePasses: number;
  /** Submitted screen-space refraction batches, before GPU visibility. */
  readonly transmissionBatches: number;
  /** Distinct refraction inputs used by the submitted batches, up to eight. */
  readonly transmissionLayers: number;
  /** Objects with a per-material envMap that cannot be sampled. */
  readonly environmentApproximations: number;
  /** Probe source submitted for the current view. */
  readonly environmentMap:
    | 'none'
    | 'pending'
    | 'equirectangular'
    | 'equirectangular-hdr'
    | 'cube'
    | 'sky-hdr'
    | 'cube-hdr';
  readonly environmentIntensity: number;
  readonly dynamicPoints: number;
  /** Number of new environment source revisions submitted this pass. */
  readonly environmentBakes: number;
  /** Inactive environment revisions successfully restored this pass. */
  readonly environmentCacheHits: number;
  readonly expandedPoints: number;
  /** Visible Sprite draws submitted by this scene pass. */
  readonly sprites: number;
  readonly expandedSegments: number;
  readonly independentEmissiveMaps: number;
  readonly fragmentAO: number;
  readonly vertexAO: number;
  readonly diagnostics?: { readonly skipped: number; readonly simplified: number };
  /** True when the previously submitted static scene was reused. */
  readonly retainedScene?: boolean;
  /** Scene nodes validated for automatic reuse. Does not count instances. */
  readonly retainedChecks?: number;
  /** Invalidation strategy of the reused scene, omitted on a fresh extraction. */
  readonly retainedTracking?: 'events' | 'scan' | 'manual';
  readonly instanceBytes: number;
  readonly visibilityDispatches: number;
}
export class TideRenderer {
  setNodesHandler(handler: { readonly isWebGLNodesHandler: true }): void;
  constructor(parameters?: WebGLRendererParameters);
  readonly isTideRenderer: true;
  readonly samples: 0 | 1 | 4;
  readonly currentSamples: 0 | 1 | 4;
  /** @internal Screen-space root for GamePanel and HUD composition. */
  readonly overlayRoot: import('three/src/Three.Core.js').Scene;
  diagnostics: boolean;
  /** Set false and clear() explicitly to composite screen passes sampling render targets. */
  autoClear: boolean;
  readonly domElement: HTMLCanvasElement;
  readonly ready: Promise<void>;
  readonly info: {
    autoReset: boolean;
    /** Opt in to per-pass CPU timings. Unmeasured durations are null. */
    measureTimings: boolean;
    /** Renderer lifetime, one entry per affected material and warning code. */
    readonly warnings: ReadonlyArray<
      | {
          readonly code: 'PROBE_ROOM';
          readonly message: string;
          readonly objectId: number;
          readonly materialId?: never;
        }
      | {
          readonly code:
            | 'CLEARCOAT_UNORM8'
            | 'TRANSMISSION_SCREEN_SPACE'
            | 'PHYSICAL_NORMAL_FILTER';
          readonly materialId: number;
          readonly objectId: number;
          readonly message: string;
        }
    >;
    reset(): void;
    readonly render: {
      readonly frame: number;
      readonly calls: number;
      readonly triangles: number;
      readonly lines: number;
      readonly points: number;
    };
    readonly tide: TideFrameInfo | null;
    readonly prewarm: {
      readonly rasterPipelineCreations: number;
      readonly rasterPipelineCount: number;
    } | null;
  };
  outputColorSpace: 'srgb';
  toneMapping: 0 | 1 | 2 | 4 | 7;
  toneMappingExposure: number;
  /** Accepted for compatibility. Probe refraction does not allocate a screen texture. */
  /** Fraction of the view width and height used by the HDR capture, in (0, 1]. */
  transmissionResolutionScale: number;
  /** World-space clipping planes. Enable local clipping to also apply material.clippingPlanes. */
  clippingPlanes: import('three/src/Three.Core.js').Plane[];
  localClippingEnabled: boolean;
  /**
   * When enabled, the visible DirectionalLight with castShadow is primary in any order.
   * One shadow camera is shared with SpotLight shadows and maps. PCF and PCFSoft use 3×3 filtering.
   */
  readonly shadowMap: { enabled: boolean; type: 1 | 2 };
  /** Submit pending fixed steps in this subtree without projecting or drawing. */
  flushSimulation(root: Object3D): void;
  /** Dispatch a standalone Tide3D WGSL kernel. The optional argument is a fixed-step count. */
  compute(kernel: { readonly isGpuKernel: true }, steps?: number): void;
  /** Warm geometry, textures and raster pipelines when connected, without presenting. */
  compile(scene: Object3D, camera: Camera, options?: CompileOptions): Set<Material>;
  compileAsync(scene: Object3D, camera: Camera, options?: CompileOptions): Promise<Set<Material>>;
  /** Final teardown. There is no WebGL context to restore. */
  forceContextLoss(): void;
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
  /** Split views and depth-cleared overlays inside an autoClear=false animation loop. */
  setScissor(rect: Vector4): void;
  setScissor(x: number, y: number, width: number, height: number): void;
  getScissor(out: Vector4): Vector4;
  setScissorTest(enabled: boolean): void;
  getScissorTest(): boolean;
  clearDepth(): void;
  setPixelRatio(value: number): void;
  getPixelRatio(): number;
  /** Only renderbuffer sample queries are available. There is no underlying GL context. */
  getContext(): Readonly<
    Pick<
      WebGL2RenderingContext,
      'RENDERBUFFER' | 'SAMPLES' | 'SRGB8_ALPHA8' | 'RGBA8' | 'RGBA16F' | 'DEPTH_COMPONENT24'
    > & {
      getInternalformatParameter(target: number, format: number, pname: number): Int32Array;
    }
  >;
  /** On-demand diagnostic, null without a live supporting renderer. */
  residency(): TideResidency | null;
  getRenderTarget(): WebGLRenderTarget | null;
  setRenderTarget(
    target: WebGLRenderTarget | null,
    activeCubeFace?: 0,
    activeMipmapLevel?: 0,
  ): void;
  /** Explicit opt-in for unsupported custom GLSL points and segments. Counts omissions in info.tide. */
  unsupportedPrimitives: 'error' | 'skip';
  /** Strict GPU execution by default. Legacy enables approximate scene shader baking. */
  shaderPolicy: 'strict' | 'legacy';
  /** Opaque color and depth are cleared together. Await ready first. */
  clear(color?: boolean, depth?: boolean, stencil?: boolean): void;
  getClearAlpha(): 1;
  setClearAlpha(alpha: 1): void;
  setClearColor(value: ColorRepresentation, alpha?: 1): void;
  getClearColor(target: Color): Color;
  render(scene: Object3D, camera: Camera): void;
  /** Omit revision for automatic checks. If supplied, change it after editing
   * anything except the camera and already bound simulation streams. */
  renderRetained(scene: Object3D, camera: Camera, revision?: string | number): void;
  dispose(): void;
}
export { TideRenderer as WebGLRenderer };
