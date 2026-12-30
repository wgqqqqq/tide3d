// Each pipeline owns its camera history. RenderTarget descriptors stay in the
// SDK. The backing textures remain resident in the renderer that created them.
import { HalfFloatType, Matrix4, NearestFilter, WebGLRenderTarget } from './three.core.js';

function cameraFrame() {
  const target = () => new WebGLRenderTarget(1, 1, { type: HalfFloatType });
  const color = target(),
    depth = target();
  depth.texture.minFilter = depth.texture.magFilter = NearestFilter;
  depth.tideCameraOutput = 'reflectance-depth';
  depth.opaqueOnly = true;
  return { color, depth, clip: new Matrix4() };
}

function release(frame) {
  frame.color.dispose();
  frame.depth.dispose();
}

export class CameraHistory {
  #front;
  #back = cameraFrame();
  #source;
  #camera;
  #scene;

  reset() {
    this.#source = this.#camera = this.#scene = undefined;
  }

  // The write pair is never the read pair. No copy, readback or allocation
  // on a steady frame. Only an explicit temporal consumer keeps a second pair.
  begin(source, w, h, temporal) {
    if (!temporal && this.#front) {
      release(this.#front);
      this.#front = undefined;
      this.reset();
    }
    const valid =
      temporal &&
      this.#source === source &&
      this.#scene === source.scene &&
      this.#camera === source.camera &&
      this.#front?.color.width === w &&
      this.#front.color.height === h;
    if (!valid) this.reset();
    this.#back.color.setSize(w, h);
    this.#back.depth.setSize(w, h);
    return { current: this.#back, previous: valid ? this.#front : null };
  }

  // Commit after the final destination and target restoration both succeed.
  commit(source, temporal) {
    if (!temporal) return;
    this.#back.clip.multiplyMatrices(
      source.camera.projectionMatrix,
      source.camera.matrixWorldInverse,
    );
    this.#camera = source.camera;
    this.#scene = source.scene;
    this.#source = source;
    const spare = this.#front ?? cameraFrame();
    this.#front = this.#back;
    this.#back = spare;
  }

  dispose() {
    this.reset();
    if (this.#front) release(this.#front);
    this.#front = undefined;
    release(this.#back);
  }
}
