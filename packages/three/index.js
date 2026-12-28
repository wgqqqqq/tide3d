// Preserve Three's object identity for math, controls, picking and loaders.
// The GPU implementation comes exclusively from Tide3D.
export * from './three.core.js';
import { Color, SRGBColorSpace, NoToneMapping } from './three.core.js';
import init, { connect } from './backend.js';
import { SceneSync } from './scene.js';

let moduleReady;
export class TideRenderer {
  isTideRenderer = true;
  outputColorSpace = SRGBColorSpace;
  toneMapping = NoToneMapping;
  shadowMap = { enabled: false };
  info = { render: { frame: 0, calls: 0, triangles: 0 }, tide: null };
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
    if (!(ratio > 0 && Number.isFinite(ratio))) throw new RangeError('Invalid pixel ratio');
    this.#ratio = ratio;
    this.setSize(this.#width, this.#height, false);
  }
  setSize(width, height, updateStyle = true) {
    if (!(width >= 0 && height >= 0 && Number.isFinite(width) && Number.isFinite(height)))
      throw new RangeError('Invalid canvas dimensions');
    this.#width = width;
    this.#height = height;
    const c = this.domElement,
      w = Math.floor(width * this.#ratio),
      h = Math.floor(height * this.#ratio);
    if (c.width !== w) c.width = w;
    if (c.height !== h) c.height = h;
    if (updateStyle) {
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
  setClearColor(value, alpha = 1) {
    if (alpha !== 1) throw new Error('Tide3D supports opaque clear colors');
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
    this.#sync.draw(
      this.#backend,
      scene,
      camera,
      this.domElement.width,
      this.domElement.height,
      this.#clear.getHex(),
      this.info,
      this.shadowMap,
    );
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
