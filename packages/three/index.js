// Preserve Three's object identity for math, controls, picking and loaders.
// The GPU implementation comes exclusively from Tide3D.
export * from './three.core.js';
/** PCSS radius is the maximum filter footprint in shadow texels. */
export function setShadowFilter(light, filter) {
  if (!light?.isDirectionalLight || !['pcf', 'pcss'].includes(filter))
    throw TypeError('Expected a DirectionalLight and pcf or pcss');
  light.shadow.filter = filter;
}
export { PMREMGenerator } from './probes.js';
export { CubeCamera, WebGLCubeRenderTarget } from './cube-camera.js';
import {
  Color,
  WebGLRenderTarget,
  HalfFloatType,
  NearestFilter,
  Vector4,
  Scene,
  SRGBColorSpace,
  NoToneMapping,
  LinearToneMapping,
  ReinhardToneMapping,
  ACESFilmicToneMapping,
  NeutralToneMapping,
  PCFShadowMap,
  PCFSoftShadowMap,
} from './three.core.js';
import init, { connect } from './backend.js';
import { ObjectMotion } from './object-motion.js';
import { ScreenLayers } from './screen-layers.js';
import { SceneSync } from './scene.js';
import { installNativeGeometry, geometryStats } from './geometry.js';
export { geometryStats };
export { SceneBehavior } from './scene-behavior.js';
export { TransformBatch } from './transform-batch.js';
export { heightfieldGeometry, PointIndex2D } from './geometry.js';

import { cameraLayout } from './target-validation.js';
import { TargetPasses, validateTarget, readsTarget, requiresScenePass } from './targets.js';

const pendingSimulation = Symbol.for('tide3d.pendingSimulation');

function submitPending(root, backend, counters) {
  const jobs = root[pendingSimulation];
  if (!jobs?.size) return;
  counters ??= {};
  counters.transferCalls ??= 0;
  counters.transferBytes ??= 0;
  counters.instanceBytes ??= 0;
  // Successful jobs remove themselves. Failures remain scheduled for retry.
  for (const submit of jobs) submit(backend.kernelOwner ?? backend, counters);
}

// Report only offscreen renderbuffer capabilities that this renderer
// actually exposes. Native surface MSAA is separate from user-created targets.
const renderbufferQueries = Object.freeze({
  RENDERBUFFER: 0x8d41,
  SAMPLES: 0x80a9,
  SRGB8_ALPHA8: 0x8c43,
  RGBA8: 0x8058,
  RGBA16F: 0x881a,
  DEPTH_COMPONENT24: 0x81a6,
  getInternalformatParameter(target, format, pname) {
    if (
      target !== this.RENDERBUFFER ||
      pname !== this.SAMPLES ||
      ![this.SRGB8_ALPHA8, this.RGBA8, this.RGBA16F, this.DEPTH_COMPONENT24].includes(format)
    )
      throw new RangeError('Unsupported renderbuffer capability query');
    // The private Depth32Float attachment cannot be resolved to texture
    // data as a sampled DEPTH_COMPONENT24 renderbuffer.
    return new Int32Array(format === this.DEPTH_COMPONENT24 ? [] : [4]);
  },
});

installNativeGeometry();
let moduleReady;
export class TideRenderer {
  isTideRenderer = true;
  // Explicit diagnostic pass for compatibility testing. Default rendering
  // must still reject features that cannot be faithfully represented.
  diagnostics = false;
  autoClear = true;
  unsupportedPrimitives = 'error';
  shaderPolicy = globalThis.__tideHost?.shaderPolicy ?? 'strict';
  outputColorSpace = SRGBColorSpace;
  toneMapping = NoToneMapping;
  toneMappingExposure = 1;
  transmissionResolutionScale = 1;
  clippingPlanes = [];
  localClippingEnabled = false;
  shadowMap = { enabled: false, type: PCFShadowMap };
  info = {
    autoReset: true,
    measureTimings: false,
    warnings: [],
    render: { frame: 0, calls: 0, triangles: 0, lines: 0, points: 0 },
    tide: null,
    prewarm: null,
    reset() {
      this.render.calls = this.render.triangles = this.render.lines = this.render.points = 0;
    },
  };
  createMotionTracker() { return new ObjectMotion(); }
  #sync = new SceneSync();
  #overlay;
  // Screen-space meshes change independently of the persistent world. Avoid
  // allocating a scene (and generating its UUID) for ordinary three.js games.
  get overlayRoot() {
    return (this.#overlay ??= new Scene());
  }
  #target = null;
  #depthTargets = new WeakMap();
  #depthReleases = new Set();
  #passes;
  #multipass = false;
  #backend;
  #pending;
  #disposed = false;
  #loop = null;
  #request = null;
  #ratio = 1;
  #inFrame = false;
  #manual = false;
  #layers;
  #scissor;
  #scissorTest = false;
  #width;
  #height;
  #clear = new Color(0);
  #samples;
  get samples() {
    return this.#samples;
  }
  get currentSamples() {
    return this.#target?.samples ?? this.#samples;
  }
  constructor({ canvas, antialias = false, samples = 0, alpha = false, context } = {}) {
    if (context || alpha)
      throw new Error('Tide3D requires an opaque canvas without an existing GL context');
    if (![0, 1, 4].includes(samples)) throw RangeError('Expected samples = 0, 1 or 4');
    this.#samples = samples || (antialias ? 4 : 0);
    this.domElement = canvas ?? document.createElement('canvas');
    this.#width = this.domElement.width;
    this.#height = this.domElement.height;
    this.ready = this.#start();
  }
  async #start() {
    if (!globalThis.navigator?.gpu && !globalThis.__tideHost?.native)
      throw new Error('Tide3D requires WebGPU on localhost or HTTPS');
    await (moduleReady ??= init());
    if (this.#disposed) return;
    const backend = await connect(this.domElement);
    if (this.#disposed) {
      backend.free();
      return;
    }
    this.#backend = backend;
    if (this.#pending) {
      const [scene, camera] = this.#pending;
      this.#pending = null;
      this.render(scene, camera);
    }
    this.#schedule();
  }
  #schedule() {
    if (this.#backend && this.#loop && this.#request === null && !this.#disposed)
      this.#request = requestAnimationFrame(this.#frame);
  }
  #frame = (time) => {
    this.#request = null;
    this.#passes?.resetScreen();
    this.#inFrame = true;
    try {
      this.#loop?.(time);
      if (this.#manual && !this.#disposed) {
        if (this.#layers?.count)
          this.#layers.resolve(this.#passes, this.domElement, this.#clear, this.info);
        else this.#passes.clear(null, this.domElement, this.#clear);
      }
    } finally {
      this.#inFrame = this.#manual = false;
      this.#layers?.reset();
    }
    this.#schedule();
  };
  setAnimationLoop(callback) {
    if (this.#disposed) return;
    this.#loop = callback;
    if (!callback && this.#request !== null) {
      cancelAnimationFrame(this.#request);
      this.#request = null;
    }
    this.#schedule();
  }
  getPixelRatio() {
    return this.#ratio;
  }
  setPixelRatio(ratio) {
    if (ratio !== undefined) this.setDrawingBufferSize(this.#width, this.#height, ratio);
  }
  setDrawingBufferSize(width, height, ratio) {
    if (!(ratio > 0 && Number.isFinite(ratio))) throw new RangeError('Invalid pixel ratio');
    const c = this.domElement,
      w = Math.floor(width * ratio),
      h = Math.floor(height * ratio);
    if (
      !Number.isFinite(width) ||
      !Number.isFinite(height) ||
      width < 0 ||
      height < 0 ||
      !(w <= 0xffffffff && h <= 0xffffffff)
    )
      throw new RangeError('Invalid canvas dimensions');
    this.#width = width;
    this.#height = height;
    this.#ratio = ratio;
    if (c.width !== w) c.width = w;
    if (c.height !== h) c.height = h;
  }
  setSize(width, height, updateStyle = true) {
    this.setDrawingBufferSize(width, height, this.#ratio);
    if (updateStyle) {
      const c = this.domElement;
      c.style.width = width + 'px';
      c.style.height = height + 'px';
    }
  }
  getSize(target) {
    return target.set(this.#width, this.#height);
  }
  getDrawingBufferSize(target) {
    return target.set(this.domElement.width, this.domElement.height);
  }
  getViewport(target) {
    return target.set(0, 0, this.#width, this.#height);
  }
  getCurrentViewport(target) {
    if (this.#target) return target.copy(this.#target.viewport);
    // Native hosts render into a window-owned target, independent of the JS canvas.
    if (globalThis.__tideHost?.native)
      return target.set(0, 0, globalThis.innerWidth, globalThis.innerHeight);
    return target.set(0, 0, this.domElement.width, this.domElement.height);
  }
  setViewport(x, y, width, height) {
    if (x?.isVector4) ({ x, y, z: width, w: height } = x);
    if (x !== 0 || y !== 0 || width !== this.#width || height !== this.#height)
      throw new RangeError('Tide3D supports only the full canvas viewport');
  }
  setScissor(x, y, w, h) {
    if (x?.isVector4) ({ x, y, z: w, w: h } = x);
    if (![x, y, w, h].every(Number.isFinite) || w < 0 || h < 0)
      throw RangeError('Invalid scissor rectangle');
    (this.#scissor ??= new Vector4()).set(x, y, w, h);
  }
  getScissor(out) {
    return this.#scissor ? out.copy(this.#scissor) : out.set(0, 0, this.#width, this.#height);
  }
  setScissorTest(enable) {
    this.#scissorTest = !!enable;
  }
  getScissorTest() {
    return this.#scissorTest;
  }
  clearDepth() {
    if (!this.#manual || this.#target)
      throw Error('clearDepth() requires a manually cleared screen animation frame');
    (this.#layers ??= new ScreenLayers(!this.isWebGPURenderer, this.#samples)).clearDepth();
  }
  getContext() {
    return renderbufferQueries;
  }
  // Opt-in only. Reading live host buffers requires no GPU readback and
  // includes dormant scene batches that a draw counter cannot observe.
  residency() {
    if (!this.#backend?.residency) return null;
    const [
      batches,
      activeBatches,
      geometryBytes,
      instanceBytes,
      releasedBatches,
      releasedGeometryBytes,
      baseImages,
      surfaceImages,
    ] = this.#backend.residency();
    return {
      batches,
      activeBatches,
      geometryBytes,
      instanceBytes,
      releasedBatches,
      releasedGeometryBytes,
      baseImages,
      surfaceImages,
    };
  }
  getRenderTarget() {
    return this.#target;
  }
  setRenderTarget(target, activeCubeFace = 0, activeMipmapLevel = 0) {
    if (activeCubeFace !== 0 || activeMipmapLevel !== 0)
      throw new Error('Expected default render target or 2D mip level zero');
    if (target !== null) {
      validateTarget(target);
      this.#multipass = true;
    }
    this.#target = target;
  }
  clear(color = true, depth = true, stencil = true) {
    if (this.#disposed) throw Error('Cannot clear after dispose()');
    if (!color && !depth && !stencil) return;
    if (!color || !depth) throw Error('Tide3D currently clears color and depth together');
    if (!this.#backend) throw Error('Await renderer.ready before clear()');
    this.#passes ??= new TargetPasses(this.#backend, this.#samples);
    if (this.#inFrame && !this.autoClear && !this.#target) {
      this.#manual = true;
      this.#layers?.reset();
      this.#passes.resetScreen();
      return;
    }
    this.#passes.clear(this.#target, this.domElement, this.#clear);
  }
  getClearAlpha() {
    return 1;
  }
  setClearAlpha(alpha) {
    if (alpha !== 1) throw new Error('Tide3D supports opaque clear colors');
  }
  setClearColor(value, alpha = 1) {
    this.setClearAlpha(alpha);
    this.#clear.set(value);
  }
  getClearColor(target) {
    return target.copy(this.#clear);
  }
  #exposure() {
    if (
      this.outputColorSpace !== SRGBColorSpace ||
      (this.toneMapping !== NoToneMapping &&
        this.toneMapping !== LinearToneMapping &&
        this.toneMapping !== ReinhardToneMapping &&
        this.toneMapping !== ACESFilmicToneMapping &&
        this.toneMapping !== NeutralToneMapping)
    )
      throw new Error(
        'Tide3D requires sRGB and NoToneMapping, LinearToneMapping, ReinhardToneMapping, NeutralToneMapping or ACESFilmicToneMapping',
      );
    if (this.shadowMap.enabled && ![PCFShadowMap, PCFSoftShadowMap].includes(this.shadowMap.type))
      throw new Error('Tide3D supports PCF shadows');
    if (this.toneMapping === NoToneMapping) return null;
    if (!(Number.isFinite(this.toneMappingExposure) && this.toneMappingExposure >= 0))
      throw new RangeError('Exposure must be finite and nonnegative');
    // Match WebGLRenderer: intermediate camera targets carry scene light.
    // Applying ACES here would clip highlights before the bloom threshold.
    if (this.#target) return null;
    return this.toneMapping === NeutralToneMapping
      ? -1 - this.toneMappingExposure
      : this.toneMappingExposure;
  }
  setNodesHandler(handler) {
    if (!handler?.isWebGLNodesHandler) throw TypeError('Expected Tide3D WebGLNodesHandler');
    this.nodesHandler = handler;
  }
  compute(kernel, steps = 1) {
    if (!this.#backend || this.#disposed) throw Error('Await renderer.ready before computing');
    const run = kernel?.[Symbol.for('tide3d.compute')];
    if (typeof run !== 'function') throw TypeError('Expected a standalone GpuKernel');
    run.call(kernel, this.#backend, steps);
  }
  flushSimulation(root) {
    if (!this.#backend || this.#disposed) throw Error('Await renderer.ready before computing');
    if (!root?.isObject3D) throw TypeError('Expected a scene or Object3D');
    submitPending(root, this.#backend);
  }
  compile(scene, camera, { includeInvisible = false } = {}) {
    if (this.#disposed) throw new Error('Cannot compile after dispose()');
    if (!scene?.isObject3D || !camera?.isCamera)
      throw new TypeError('compile expects an Object3D and Camera');
    const materials = new Set();
    scene[includeInvisible ? 'traverse' : 'traverseVisible']((node) => {
      if (!node.material || !node.layers.test(camera.layers)) return;
      for (const m of Array.isArray(node.material) ? node.material : [node.material])
        if (m.visible) materials.add(m);
    });
    const backend = this.#backend;
    this.info.prewarm = null;
    if (!backend?.upload || this.#multipass) return materials;
    backend.warming?.(true);
    try {
      this.#sync.draw(
        {
          upload: backend.upload.bind(backend),
          mip_base: backend.mip_base?.bind(backend),
          projector_image: backend.projector_image?.bind(backend),
          environment_retain: backend.environment_retain?.bind(backend),
          environment_bind: backend.environment_bind?.bind(backend),
          environment_release: backend.environment_release?.bind(backend),
          environment_sky: backend.environment_sky?.bind(backend),
          environment_cube: backend.environment_cube?.bind(backend),
          environment_hdr: backend.environment_hdr?.bind(backend),
          environment_image: backend.environment_image?.bind(backend),
          environment_light: backend.environment_light?.bind(backend),
          pbr_image: backend.pbr_image?.bind(backend),
          pbr_mips: backend.pbr_mips?.bind(backend),
          physical_maps: backend.physical_maps?.bind(backend),
          pbr_ao: backend.pbr_ao?.bind(backend),
          pbr_maps: backend.pbr_maps?.bind(backend),
          pose: backend.pose?.bind(backend),
          shade: backend.shade?.bind(backend),
          packVertices: backend.packVertices?.bind(backend),
          cullSpheres: backend.cullSpheres?.bind(backend),
          uploadImage: backend.uploadImage?.bind(backend),
          uploadCanvas: backend.uploadCanvas?.bind(backend),
          createTransformTree: backend.createTransformTree?.bind(backend),
          update_indices: backend.update_indices?.bind(backend),
          sync: backend.sync.bind(backend),
          sync_poses: backend.sync_poses?.bind(backend),
          prewarm: true,
          sync_autonomous: backend.sync_autonomous?.bind(backend),
          seek_autonomous: backend.seek_autonomous?.bind(backend),
          remove: backend.remove.bind(backend),
          includeInvisible,
          render: (_w, _h, view, palette) => {
            if (backend.prewarm_pipelines) {
              const [rasterPipelineCreations, rasterPipelineCount] = backend.prewarm_pipelines(
                Float32Array.from(view),
                Float32Array.from(palette),
              );
              this.info.prewarm = { rasterPipelineCreations, rasterPipelineCount };
            }
            // Nothing was presented. Force the next draw to publish a complete palette.
            return false;
          },
        },
        scene,
        camera,
        this.domElement.width,
        this.domElement.height,
        this.#clear.getHex(),
        this.info,
        this.shadowMap,
        this.diagnostics,
        this.#exposure(),
        0,
        this.unsupportedPrimitives,
        null,
        this.shaderPolicy === 'legacy' ? null : () => null,
        undefined,
        this.#ratio,
        false,
        this,
      );
    } finally {
      backend.warming?.(false);
    }
    return materials;
  }
  async compileAsync(scene, camera, options) {
    await this.ready;
    const materials = this.compile(scene, camera, options);
    await this.#backend?.completion?.();
    return materials;
  }
  forceContextLoss() {
    // Native/WebGPU devices are not recoverable WebGL contexts.
    this.dispose();
  }
  // The host owns submission. A nested or throwing effect must leave the
  // outer scope unchanged. Standalone draws retain immediate semantics.
  [Symbol.for('tide3d.renderPasses')](pass, scene, camera) {
    const backend = this.#backend;
    if (!backend?.group_passes || backend.group_passes(true))
      return pass.render(this, scene, camera);
    try {
      return pass.render(this, scene, camera);
    } finally {
      if (this.#backend === backend) backend.group_passes(false);
    }
  }
  render(scene, camera) {
    return this.#draw(scene, camera);
  }
  // Omit the revision to check render dependencies. A supplied revision
  // explicitly takes responsibility for invalidating static scene data.
  renderRetained(scene, camera, revision) {
    if (revision !== undefined && typeof revision !== 'string' && !Number.isSafeInteger(revision))
      throw TypeError('renderRetained needs a scene revision (string or integer)');
    return this.#draw(scene, camera, revision ?? null);
  }
  #draw(scene, camera, revision) {
    if (this.#disposed) throw new Error('Cannot render after dispose()');
    if (!this.#backend) {
      if (this.tideDirectPipeline) throw Error('Await renderer.ready before direct output');
      this.#pending = this.#multipass ? null : [scene, camera];
      return;
    }
    const output = this.#target;
    if (output?.depthTexture) {
      // Host depth is not a sampleable view. Render the matching opaque
      // projection to an FP16 red channel, with the same viewport and clip.
      let copy = this.#depthTargets.get(output);
      if (!copy) {
        copy = new WebGLRenderTarget(output.width, output.height, {
          type: HalfFloatType,
          minFilter: NearestFilter,
          magFilter: NearestFilter,
        });
        copy.tideCameraOutput = 'device-depth';
        copy.opaqueOnly = true;
        this.#depthTargets.set(output, copy);
        const dispose = () => {
          output.removeEventListener('dispose', dispose);
          this.#depthTargets.delete(output);
          this.#depthReleases.delete(dispose);
          copy.dispose();
        };
        this.#depthReleases.add(dispose);
        output.addEventListener('dispose', dispose);
      }
      copy.setSize(output.width, output.height);
      this.#target = copy;
      try {
        this.#draw(scene, camera);
        this.#passes.aliasDepth(output.depthTexture, copy);
      } finally {
        this.#target = output;
      }
    }
    const exposure = this.#exposure();
    const { render, autoReset } = this.info;
    const { frame, calls, triangles } = render;
    if (this.shaderPolicy !== 'strict' && this.shaderPolicy !== 'legacy')
      throw Error("shaderPolicy must be 'strict' or 'legacy'");
    const sample = this.#multipass && !this.#target && readsTarget(scene);
    if (this.tideDirectPipeline && (sample || this.#manual))
      throw Error('Direct output cannot sample an attachment or use a manual screen layer');
    if (sample && this.#manual) {
      if (this.#layers?.count)
        throw Error('Use an explicit render target before a fullscreen pass');
      this.#manual = false; // Existing shader-only layers retain their own draw table.
    }
    if (this.#scissorTest && (this.#target || !this.#manual))
      throw Error('Scissor requires a manually cleared screen animation frame');
    const linear =
      this.isWebGPURenderer &&
      !this.tideDirectPipeline &&
      !this.#target &&
      !sample &&
      !this.#manual &&
      exposure === null;
    const layered = !this.#target && (this.#manual || linear);
    const pass = this.#target || sample;
    const cameraPass =
      pass &&
      (cameraLayout(this.#target) || this.clippingPlanes?.length || requiresScenePass(scene));
    if (cameraPass && this.#target?.textures.length > 1)
      throw Error('MRT requires a ShaderMaterial pass');
    if (cameraPass && !this.#backend.target_scene)
      throw Error('Lit camera targets unavailable on this host');
    if (!cameraPass && pass) {
      this.#sync.invalidateSnapshot(true);
      try {
        this.#passes ??= new TargetPasses(this.#backend, this.#samples);
        this.#passes.draw(
          this.#target,
          scene,
          camera,
          this.domElement,
          this.#clear,
          this.info,
          null,
          !this.autoClear && !this.#target && !scene.background,
        );
      } finally {
        if (render.frame === frame) this.#sync?.invalidateSnapshot();
      }
    } else {
      const target = layered
        ? (this.#layers ??= new ScreenLayers(!this.isWebGPURenderer, this.#samples)).next(
            this.domElement,
            camera,
            this.#scissorTest ? this.#scissor : null,
            this.#ratio,
            scene.background,
          )
        : this.#target;
      if (target) this.#passes ??= new TargetPasses(this.#backend, this.#samples);
      this.#sync.draw(
        this.#backend,
        scene,
        camera,
        target?.width ?? this.domElement.width,
        target?.height ?? this.domElement.height,
        // One reserved bit above RGB24 requests transparent black for
        // a depth-cleared layer. Ordinary canvas backgrounds remain opaque.
        layered && this.#layers.count > 1 && !scene.background ? 0x1000000 : this.#clear.getHex(),
        this.info,
        this.shadowMap,
        this.diagnostics,
        exposure,
        target ? this.#passes.attachment(target) : 0,
        this.unsupportedPrimitives,
        target ? null : this.#overlay,
        this.shaderPolicy === 'legacy' || this.diagnostics
          ? null
          : (objects) => {
              if (!this.#backend.target_layer)
                throw Error('ShaderMaterial requires an updated Tide3D backend with target_layer');
              this.#passes ??= new TargetPasses(this.#backend, this.#samples);
              const stats = { render: { frame: 0 } };
              this.#passes.draw(
                target,
                scene,
                camera,
                this.domElement,
                this.#clear,
                stats,
                objects,
              );
              return stats;
            },
        revision,
        this.#target ? 1 : this.#ratio,
        layered && !this.isWebGPURenderer,
        this,
        target?.[Symbol.for('tide3d.planarReflection')]
          ? this.#passes.planarSource(target[Symbol.for('tide3d.planarReflection')], target)
          : 0,
      );
    }
    if (linear) {
      try {
        // The fullscreen transfer is part of this camera draw. Account for
        // its calls without replacing scene metrics with a one-quad pass.
        const display = { render: { frame: 0, calls: 0, triangles: 0 } };
        this.#layers.resolve(this.#passes, this.domElement, this.#clear, display);
        if (display.render.frame && render.frame !== frame) {
          render.calls += display.render.calls;
          render.triangles += display.render.triangles;
        }
      } finally {
        this.#layers.reset();
      }
    }
    // Visible producers have already consumed their tickets in the draw pass.
    submitPending(scene, this.#backend, render.frame !== frame ? this.info.tide : undefined);
    if (render.frame !== frame) {
      this.info.tide.shaderPolicy = this.shaderPolicy;
      // Web submits immediately. Native counters are sampled by the host after draw().
      if (!pass && !layered && this.#backend.raster_pipeline_creations) {
        this.info.tide.rasterPipelineCreations = this.#backend.raster_pipeline_creations();
        this.info.tide.rasterPipelineCount = this.#backend.raster_pipeline_count();
      }
    }
    // Replay collects references here. Rust reads them only after the
    // queue has drained, outside of the CPU submission measurement.
    if (globalThis.__tideHost?.frameStats && render.frame !== frame) {
      globalThis.__tideHost.frameStats.push(this.info.tide);
      globalThis.__tideHost.geometryStats = geometryStats;
    }
    // SceneSync updates draw counters only when the surface accepts a frame.
    if (!autoReset && render.frame !== frame) {
      render.calls += calls;
      render.triangles += triangles;
    }
  }
  dispose() {
    this.setAnimationLoop(null);
    this.#disposed = true;
    this.#pending = null;
    this.#sync?.dispose();
    this.#sync = null;
    this.#overlay = null;
    this.#layers?.dispose();
    this.#layers = null;
    for(const release of this.#depthReleases)release();
    this.#passes?.dispose();
    this.#passes = null;
    this.#target = null;
    this.#backend?.group_passes?.(false);
    this.#backend?.free();
    this.#backend = null;
  }
}

export { TideRenderer as WebGLRenderer };
