// Preserve Three's object identity for math, controls, picking and loaders.
// The GPU implementation comes exclusively from Tide3D.
export * from './three.core.js';
import { Color, SRGBColorSpace, NoToneMapping } from './three.core.js';
import init, { connect } from './backend.js';
import { SceneSync } from './scene.js';

// Report only offscreen renderbuffer capabilities that this renderer
// actually exposes. Native surface MSAA is separate from user-created targets.
const renderbufferQueries = Object.freeze({
  RENDERBUFFER: 0x8d41,
  SAMPLES: 0x80a9,
  SRGB8_ALPHA8: 0x8c43,
  RGBA8: 0x8058,
  DEPTH_COMPONENT24: 0x81a6,
  getInternalformatParameter(target, format, pname) {
    if (
      target !== this.RENDERBUFFER ||
      pname !== this.SAMPLES ||
      ![this.SRGB8_ALPHA8, this.RGBA8, this.DEPTH_COMPONENT24].includes(format)
    )
      throw new RangeError('Unsupported renderbuffer capability query');
    return new Int32Array(0);
  },
});

let moduleReady;
export class TideRenderer {
  isTideRenderer = true;
  // Explicit diagnostic pass for compatibility testing. Default rendering
  // must still reject features that cannot be faithfully represented.
  diagnostics = false;
  outputColorSpace = SRGBColorSpace;
  toneMapping = NoToneMapping;
  shadowMap = { enabled: false };
  info = {
    autoReset: true,
    render: { frame: 0, calls: 0, triangles: 0, lines: 0, points: 0 },
    tide: null,
    reset() {
      this.render.calls = this.render.triangles = this.render.lines = this.render.points = 0;
    },
  };
  #sync = new SceneSync();
  #backend;
  #pending;
  #disposed = false;
  #loop = null;
  #request = null;
  #ratio = 1;
  #width;
  #height;
  #clear = new Color(0);
  constructor({ canvas, antialias = true, alpha = false, context } = {}) {
    if (context || alpha)
      throw new Error('Tide3D requires an opaque canvas without an existing GL context');
    if (!antialias) console.warn('Tide3D uses fixed 4x MSAA');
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
    this.#loop?.(time);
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
  getContext() {
    return renderbufferQueries;
  }
  getRenderTarget() {
    return null;
  }
  setRenderTarget(target, activeCubeFace = 0, activeMipmapLevel = 0) {
    if (target !== null || activeCubeFace !== 0 || activeMipmapLevel !== 0)
      throw new Error('Tide3D supports only the default render target');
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
  render(scene, camera) {
    if (this.#disposed) throw new Error('Cannot render after dispose()');
    if (!this.#backend) {
      this.#pending = [scene, camera];
      return;
    }
    if (this.toneMapping !== NoToneMapping || this.outputColorSpace !== SRGBColorSpace)
      throw new Error('Tide3D currently requires sRGB and NoToneMapping');
    const { render, autoReset } = this.info;
    const { frame, calls, triangles } = render;
    this.#sync.draw(
      this.#backend,
      scene,
      camera,
      this.domElement.width,
      this.domElement.height,
      this.#clear.getHex(),
      this.info,
      this.shadowMap,
      this.diagnostics,
    );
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
    this.#sync = null;
    this.#backend?.free();
    this.#backend = null;
  }
}

export { TideRenderer as WebGLRenderer };
