// Three-compatible entry for a world -> Bloom -> output chain. Unsupported
// pass order must be visible to authors instead of silently losing a pass.
import { HalfFloatType, PlaneGeometry, WebGLRenderTarget, Vector2 } from '@tide3d/three';
import { fullscreen, displayExposure } from './effects.js';
import { blur, displayTransform } from './bloom-glsl.js';

// Retain the linear scene through all five scales and transform to display once.
// The lightweight engine Bloom option remains a separate single-scale filter.
const kernels = [6, 10, 14, 18, 22];
const highlight = `
uniform float threshold;
void main(){
  vec3 c=texture2D(imageMap,vUv).rgb;
  float y=dot(c,vec3(0.2126,0.7152,0.0722));
  gl_FragColor=vec4(c*smoothstep(threshold,threshold+0.01,y),1.0);
}`;
const combine =
  displayTransform +
  kernels.map((_, i) => 'uniform sampler2D mip' + i + ';uniform float gain' + i + ';').join('\n') +
  'void main(){vec3 result=texture2D(imageMap,vUv).rgb;' +
  kernels.map((_, i) => 'result+=gain' + i + '*texture2D(mip' + i + ',vUv).rgb;').join('\n') +
  'gl_FragColor=vec4(toDisplay(result),1.0);}';

class BloomPyramid {
  size = new Vector2();
  geometry = new PlaneGeometry(2, 2);
  targets = [];
  passes = [];
  threshold = { value: 0 };
  exposure = { value: 0 };
  constructor() {
    const target = (depthBuffer = false) => {
      const t = new WebGLRenderTarget(1, 1, { type: HalfFloatType, depthBuffer });
      this.targets.push(t);
      return t;
    };
    const pass = (input, params, shader) => {
      const p = fullscreen(
        this.geometry,
        { imageMap: { value: input.texture }, ...params },
        shader,
      );
      this.passes.push(p);
      return p.scene;
    };
    this.world = target(true);
    this.bright = target();
    this.extract = pass(this.world, { threshold: this.threshold }, highlight);
    const uniforms = { displayExposure: this.exposure };
    let input = this.bright;
    this.levels = kernels.map((radius, i) => {
      const h = target(),
        v = target(),
        dx = new Vector2(),
        dy = new Vector2(),
        sigma = { value: radius / 3 };
      const horizontal = pass(input, { axis: { value: dx }, sigma }, blur);
      const vertical = pass(h, { axis: { value: dy }, sigma }, blur);
      const gain = { value: 0 };
      uniforms['mip' + i] = { value: v.texture };
      uniforms['gain' + i] = gain;
      input = v;
      return { h, v, horizontal, vertical, dx, dy, gain };
    });
    this.resolve = pass(this.world, uniforms, combine);
  }
  render(renderer, scene, camera, glow) {
    if (renderer.getRenderTarget()) throw Error('Bloom requires canvas output');
    renderer.getDrawingBufferSize(this.size);
    let { x: w, y: h } = this.size;
    if (!w || !h) return;
    this.world.setSize(w, h);
    this.exposure.value = displayExposure(renderer);
    this.threshold.value = glow.threshold;
    const draw = (target, s) => {
      renderer.setRenderTarget(target);
      renderer.render(s, camera);
    };
    try {
      draw(this.world, scene);
      for (const [i, l] of this.levels.entries()) {
        w = Math.ceil(w / 2);
        h = Math.ceil(h / 2);
        if (i === 0) {
          this.bright.setSize(w, h);
          draw(this.bright, this.extract);
        }
        l.h.setSize(w, h);
        l.v.setSize(w, h);
        l.dx.set(1 / w, 0);
        l.dy.set(0, 1 / h);
        // r188 defines bloom strength relative to a 3x composite gain.
        l.gain.value = glow.enabled
          ? 3 * glow.strength * ((1 - 0.2 * i) * (1 - glow.radius) + (0.2 + 0.2 * i) * glow.radius)
          : 0;
        draw(l.h, l.horizontal);
        draw(l.v, l.vertical);
      }
    } finally {
      renderer.setRenderTarget(null);
    }
    renderer.render(this.resolve, camera);
  }
  dispose() {
    for (const t of this.targets) t.dispose();
    for (const p of this.passes) p.mesh.material.dispose();
    this.geometry.dispose();
  }
}

export class RenderPass {
  enabled = true;
  constructor(scene, camera, overrideMaterial = null, clearColor = null, clearAlpha = null) {
    if (overrideMaterial || clearColor != null || clearAlpha != null)
      throw Error('RenderPass overrides are unsupported');
    this.scene = scene;
    this.camera = camera;
  }
  dispose() {}
}
export class UnrealBloomPass {
  enabled = true;
  constructor(resolution, strength = 1, radius = 0, threshold = 0) {
    this.resolution = resolution?.clone();
    this.strength = strength;
    this.radius = radius;
    this.threshold = threshold;
  }
  setSize(w, h) {
    this.resolution?.set(w, h);
  }
  dispose() {}
}
export class OutputPass {
  enabled = true;
  dispose() {}
}
export class EffectComposer {
  passes = [];
  renderToScreen = true;
  #bloom;
  constructor(renderer, target) {
    if (target) throw Error('Custom composer buffers are unsupported');
    this.renderer = renderer;
  }
  addPass(pass) {
    if (
      !(pass instanceof RenderPass || pass instanceof UnrealBloomPass || pass instanceof OutputPass)
    )
      throw Error('Unsupported composer pass');
    this.passes.push(pass);
  }
  setSize(w, h) {
    for (const p of this.passes) p.setSize?.(w, h);
  }
  render() {
    const [world, glow, output] = this.passes;
    if (
      !this.renderToScreen ||
      this.passes.length !== 3 ||
      !(world instanceof RenderPass) ||
      !(glow instanceof UnrealBloomPass) ||
      !(output instanceof OutputPass) ||
      !world.enabled ||
      !output.enabled
    )
      throw Error('Expected RenderPass, UnrealBloomPass and OutputPass on canvas');
    if (!Number.isFinite(glow.radius) || glow.radius < 0 || glow.radius > 1)
      throw RangeError('Expected Bloom radius in [0,1]');
    if (![glow.threshold, glow.strength].every((v) => Number.isFinite(v) && v >= 0))
      throw RangeError('Expected finite nonnegative Bloom strength and threshold');
    this.#bloom ??= new BloomPyramid();
    this.#bloom.render(this.renderer, world.scene, world.camera, glow);
  }
  dispose() {
    this.#bloom?.dispose();
    this.#bloom = undefined;
  }
}
